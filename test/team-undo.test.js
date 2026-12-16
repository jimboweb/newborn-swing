// Tests for undoing a merged pull request (lib/team/undo.js, its routes, and
// undo commits in "Main has new changes" in lib/team/pull.js), milestone 7.
// Runs against the local database in .env (never production: it refuses a
// remote host).
//
// Testing rule: this only creates and deletes records it created itself: its
// own users (google_id 'team-test-<tag>-...') and team projects. At the end it
// deletes those team projects (and with them everything in them), the blobs it
// wrote that are unreferenced and newer than the run, its users' pr_reads rows
// and its users.
require('dotenv').config();
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const pool = require('../db');
const team = require('../lib/team');
const { hashContent } = require('../lib/publishedSites');

const url = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url)) {
  throw new Error('team-undo tests only run against a local database');
}

const TAG = crypto.randomBytes(4).toString('hex');
const startedAt = new Date(Date.now() - 1000);
const made = { users: [], projects: [], hashes: new Set() };
const users = {};

async function makeUser(key, name, role) {
  const { rows: [u] } = await pool.query(
    `INSERT INTO users (google_id, email, name, role) VALUES ($1, $2, $3, $4) RETURNING id`,
    [`team-test-${TAG}-${key}`, `team-test-${TAG}-${key}@example.invalid`, name, role]
  );
  made.users.push(u.id);
  users[key] = { id: u.id, name, role };
}

const track = c => { made.hashes.add(hashContent(team.normalizeContent(c))); return c; };
const HTML = [`<h1>Undo ${TAG}</h1>`, '<p>one</p>', '<p>two</p>', '<p>three</p>', '<p>four</p>', '<p>five</p>'].join('\n') + '\n';
const STARTER = {
  'index.html': HTML,
  'style.css': `h1 { color: red; } /* ${TAG} */\n`,
  'script.js': `console.log('${TAG}');\n`,
};
const htmlLine = (n, text, from = HTML) => from.split('\n').map((l, i) => (i === n ? text : l)).join('\n');

async function newProject() {
  for (const c of Object.values(STARTER)) track(c);
  const p = await team.createProject({ title: `Undo test ${TAG}`, teacherId: users.teacher.id, starterFiles: STARTER });
  made.projects.push(p.id);
  for (const key of ['maya', 'dev', 'rae']) await team.addMember({ projectId: p.id, userId: users[key].id, actorId: users.teacher.id });
  await team.setRoles({ projectId: p.id, userId: users.rae.id, roles: ['reviewer'], actorId: users.teacher.id });
  return p;
}
const ctxFor = (projectId, key) => team.membership(projectId, users[key].id);
async function edit(projectId, key, filePath, content) {
  await team.saveWorkingFile(await ctxFor(projectId, key), filePath, track(content));
}
const propose = async (projectId, key, message) => (await team.propose({ projectId, userId: users[key].id, message })).pr;
const mainOf = async projectId =>
  (await pool.query('SELECT b.* FROM branches b JOIN team_projects p ON p.main_branch_id = b.id WHERE p.id = $1', [projectId])).rows[0];
const branchOf = async (projectId, key) =>
  (await pool.query('SELECT * FROM branches WHERE project_id = $1 AND owner_user_id = $2', [projectId, users[key].id])).rows[0];
const prRow = async id => (await pool.query('SELECT * FROM pull_requests WHERE id = $1', [id])).rows[0];
const mainFiles = async projectId => team.readCommitFiles((await mainOf(projectId)).head_commit_id);
const working = async (projectId, key) => team.readWorkingFiles((await branchOf(projectId, key)).id);
async function approve(projectId, prId) {
  const pr = await prRow(prId);
  return team.approveAndMerge({
    projectId, prId, user: users.rae, mainHeadSeen: (await mainOf(projectId)).head_commit_id,
    prHeadSeen: pr.head_commit_id, ranProgram: true,
  });
}
// Edit, propose and merge in one step.
async function land(projectId, key, filePath, content, message) {
  await edit(projectId, key, filePath, content);
  const pr = await propose(projectId, key, message);
  const result = await approve(projectId, pr.id);
  return { pr: await prRow(pr.id), ...result };
}
const pullClean = async (projectId, key) => {
  const r = await team.startPull({ projectId, userId: users[key].id });
  assert.ok(r.pulled || r.upToDate, `pull had conflicts: ${JSON.stringify(r.conflicts && r.conflicts.map(c => c.path))}`);
};

// Everything an undo might touch: every branch pointer, every working file
// and the commit and event counts.
async function snapshot(projectId) {
  const { rows: branches } = await pool.query(
    'SELECT id, head_commit_id, pushed_commit_id, base_commit_id FROM branches WHERE project_id = $1 ORDER BY id', [projectId]);
  const { rows: files } = await pool.query(`
    SELECT w.branch_id, w.path, w.content, w.updated_at FROM working_files w JOIN branches b ON b.id = w.branch_id
    WHERE b.project_id = $1 ORDER BY w.branch_id, w.path`, [projectId]);
  const { rows: [c] } = await pool.query('SELECT COUNT(*)::int AS n FROM commits WHERE project_id = $1', [projectId]);
  const { rows: [e] } = await pool.query('SELECT COUNT(*)::int AS n FROM team_events WHERE project_id = $1', [projectId]);
  const { rows: prs } = await pool.query('SELECT id, status, merged_commit_id, updated_at FROM pull_requests WHERE project_id = $1 ORDER BY id', [projectId]);
  return JSON.stringify({ branches, files, commits: c.n, events: e.n, prs });
}

let server, base;
async function call(method, urlPath, { as, json } = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: { 'x-test-user': as ? String(users[as].id) : '', ...(json ? { 'Content-Type': 'application/json' } : {}) },
    body: json ? JSON.stringify(json) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* a page */ }
  return { status: res.status, text, body };
}
// The dialog, then the confirm, through the routes.
async function undoViaRoutes(projectId, prId) {
  const preview = await call('GET', `/team/${projectId}/pr/${prId}/undo`, { as: 'teacher' });
  assert.equal(preview.status, 200, preview.text);
  const done = await call('POST', `/team/${projectId}/pr/${prId}/undo`, { as: 'teacher', json: { mainHead: preview.body.mainHead } });
  return { preview: preview.body, done };
}

test.before(async () => {
  await makeUser('teacher', 'Test Teacher', 'teacher');
  await makeUser('maya', 'Maya Test', 'student');
  await makeUser('dev', 'Dev Test', 'student');
  await makeUser('rae', 'Rae Reviewer', 'student');

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json({ limit: '2mb' }));
  app.use((req, res, next) => {
    const u = Object.values(users).find(x => String(x.id) === req.get('x-test-user'));
    req.user = u || null;
    req.isAuthenticated = () => !!u;
    res.locals.user = req.user;
    next();
  });
  app.use('/team', require('../routes/team'));
  app.use('/admin/teams', require('../routes/adminTeams'));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) server.close();
  if (made.projects.length) await pool.query('DELETE FROM team_projects WHERE id = ANY($1)', [made.projects]);
  const { rowCount: blobs } = await pool.query(`
    DELETE FROM blobs b WHERE b.hash = ANY($1) AND b.created_at >= $2
      AND NOT EXISTS (SELECT 1 FROM commit_files cf WHERE cf.blob_hash = b.hash)
      AND NOT EXISTS (SELECT 1 FROM published_site_files pf WHERE pf.blob_hash = b.hash)`,
    [[...made.hashes], startedAt]);
  if (made.users.length) {
    await pool.query('DELETE FROM pr_reads WHERE user_id = ANY($1)', [made.users]);
    await pool.query(`DELETE FROM users WHERE id = ANY($1) AND google_id LIKE 'team-test-%'`, [made.users]);
  }
  console.log(`# cleanup: ${made.projects.length} test team projects, ${blobs} test blobs, ${made.users.length} test users`);
  await pool.end();
});

test('undoing a fast-forwarded pull request restores its files and keeps later changes', async () => {
  const p = await newProject();
  const green = `h1 { color: green; } /* ${TAG} */\n`;
  const maya = await land(p.id, 'maya', 'style.css', green, 'Green headings for the menu');
  assert.equal(maya.fastForward, true);
  // A later, unrelated change (dev's branch is behind, so this is a merge commit).
  const devScript = `console.log('dev ${TAG}');\n`;
  const dev = await land(p.id, 'dev', 'script.js', devScript, 'Log something useful');
  assert.equal(dev.fastForward, false);

  const before = await mainOf(p.id);
  const { preview, done } = await undoViaRoutes(p.id, maya.pr.id);
  assert.deepEqual(preview.conflicts, []);
  assert.deepEqual(preview.changes.map(c => [c.path, c.status, c.before, c.after]), [['style.css', 'changed', green, STARTER['style.css']]]);
  assert.equal(done.status, 200, done.text);

  const files = await mainFiles(p.id);
  assert.equal(files['style.css'], STARTER['style.css'], 'the undone change is gone');
  assert.equal(files['script.js'], devScript, 'the later change is kept');
  assert.equal(files['index.html'], HTML);

  const main = await mainOf(p.id);
  assert.equal(main.head_commit_id, done.body.undoCommitId);
  assert.equal(main.pushed_commit_id, done.body.undoCommitId);
  const { rows: [commit] } = await pool.query('SELECT * FROM commits WHERE id = $1', [main.head_commit_id]);
  assert.deepEqual(commit.parent_ids, [before.head_commit_id]);
  assert.deepEqual(commit.author_ids, [users.teacher.id]);
  assert.equal(commit.message, `Undo pull request #${maya.pr.id}: Green headings for the menu`);

  // The pull request stays merged, with an Undone tag on its page and lists.
  assert.equal((await prRow(maya.pr.id)).status, 'merged');
  const page = await call('GET', `/team/${p.id}/pr/${maya.pr.id}`, { as: 'dev' });
  assert.ok(page.text.includes('tag-undone'));
  const teacherPage = await call('GET', `/team/${p.id}/pr/${maya.pr.id}`, { as: 'teacher' });
  assert.ok(!teacherPage.text.includes('id="undo-btn"'), 'no Undo button once undone');
  const home = await call('GET', `/team/${p.id}`, { as: 'maya' });
  assert.ok(home.text.includes('tag-undone'));
  const admin = await call('GET', `/admin/teams/${p.id}`, { as: 'teacher' });
  assert.ok(admin.text.includes('tag-undone'));
  assert.ok(!admin.text.includes(`/pr/${maya.pr.id}?undo=1`), 'no Undo link for an undone change');
  assert.ok(admin.text.includes(`/pr/${dev.pr.id}?undo=1`), 'Undo link for a merged one');

  const timeline = (await team.teamHome(await ctxFor(p.id, 'dev'))).timeline.map(t => t.text);
  assert.ok(timeline.includes("Teacher undid Maya Test's change 'Green headings for the menu'"));
});

test('undoing a merge-commit pull request restores its files and keeps the others', async () => {
  const p = await newProject();
  const maya = await land(p.id, 'maya', 'style.css', `h1 { color: green; } /* ${TAG} */\n`, 'Green headings for the menu');
  const devHtml = htmlLine(5, '<p>five, by dev</p>');
  const dev = await land(p.id, 'dev', 'index.html', devHtml, 'Better last paragraph');
  assert.equal(dev.fastForward, false);
  // Something after it, too.
  await pullClean(p.id, 'maya');
  const later = await land(p.id, 'maya', 'script.js', `console.log('later ${TAG}');\n`, 'A later script change');

  const { preview, done } = await undoViaRoutes(p.id, dev.pr.id);
  assert.deepEqual(preview.changes.map(c => c.path), ['index.html']);
  assert.equal(done.status, 200, done.text);
  const files = await mainFiles(p.id);
  assert.equal(files['index.html'], HTML, 'dev\'s change is gone');
  assert.equal(files['style.css'], `h1 { color: green; } /* ${TAG} */\n`, 'the earlier change is kept');
  assert.equal(files['script.js'], `console.log('later ${TAG}');\n`, 'the later change is kept');
  assert.ok(later.pr);
});

test("undo that overlaps later changes is refused, names the files, and changes nothing", async () => {
  const p = await newProject();
  const maya = await land(p.id, 'maya', 'index.html', htmlLine(1, '<p>one, by maya</p>'), 'Change paragraph one');
  // Dev pulls, then changes the very same line.
  await pullClean(p.id, 'dev');
  await land(p.id, 'dev', 'index.html', htmlLine(1, '<p>one, by dev</p>'), 'Change paragraph one again');
  // Unproposed edits on a branch must survive untouched.
  await edit(p.id, 'maya', 'script.js', `console.log('unsaved ${TAG}');\n`);

  const before = await snapshot(p.id);
  const preview = await call('GET', `/team/${p.id}/pr/${maya.pr.id}/undo`, { as: 'teacher' });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.conflicts, ['index.html']);
  assert.deepEqual(preview.body.changes, []);
  const r = await call('POST', `/team/${p.id}/pr/${maya.pr.id}/undo`, { as: 'teacher', json: { mainHead: preview.body.mainHead } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "Later changes overlap this one. Undo can't be done automatically.");
  assert.deepEqual(r.body.conflicts, ['index.html']);
  assert.equal(await snapshot(p.id), before, 'main, every branch, every working file, commits and events unchanged');
  assert.equal(await team.isUndone(p.id, maya.pr.id), false);
});

test('if main moves while the dialog is open, the undo is refused with reload', async () => {
  const p = await newProject();
  const maya = await land(p.id, 'maya', 'style.css', `h1 { color: green; } /* ${TAG} */\n`, 'Green headings for the menu');
  const preview = await call('GET', `/team/${p.id}/pr/${maya.pr.id}/undo`, { as: 'teacher' });
  // Meanwhile another change is merged.
  await land(p.id, 'dev', 'script.js', `console.log('meanwhile ${TAG}');\n`, 'A change made meanwhile');
  const before = await snapshot(p.id);
  const r = await call('POST', `/team/${p.id}/pr/${maya.pr.id}/undo`, { as: 'teacher', json: { mainHead: preview.body.mainHead } });
  assert.equal(r.status, 409);
  assert.equal(r.body.reload, true);
  assert.equal(await snapshot(p.id), before);
  // Looking again works.
  const again = await undoViaRoutes(p.id, maya.pr.id);
  assert.equal(again.done.status, 200);
});

test('after an undo every branch sees it in "Main has new changes", and pulling brings it in', async () => {
  const p = await newProject();
  const green = `h1 { color: green; } /* ${TAG} */\n`;
  const maya = await land(p.id, 'maya', 'style.css', green, 'Green headings for the menu');
  await pullClean(p.id, 'dev');
  assert.equal((await team.newChanges(await ctxFor(p.id, 'dev'))).count, 0);

  const { done } = await undoViaRoutes(p.id, maya.pr.id);
  assert.equal(done.status, 200);

  // Dev (already had the change) and Maya (its author) both see one new change.
  for (const key of ['dev', 'maya']) {
    const nc = await team.newChanges(await ctxFor(p.id, key));
    assert.equal(nc.behind, true, key);
    assert.equal(nc.count, 1, key);
    assert.equal(nc.list[0].title, "Teacher undid 'Green headings for the menu'");
    assert.equal(nc.list[0].undo, true);
  }
  // Rae's branch never pulled Maya's merge: it shows both, oldest first.
  const rae = await team.newChanges(await ctxFor(p.id, 'rae'));
  assert.deepEqual(rae.list.map(c => c.title), ['Green headings for the menu', "Teacher undid 'Green headings for the menu'"]);

  // The IDE's banner gets it (the branch page carries it in TEAM.behind).
  const ide = await call('GET', `/team/${p.id}/branch`, { as: 'dev' });
  assert.equal(ide.status, 200);
  assert.ok(ide.text.includes("Teacher undid 'Green headings for the menu'"));

  // Pulling brings the undo in, including on the author's own branch.
  for (const key of ['dev', 'maya']) {
    assert.equal((await working(p.id, key))['style.css'], green, `${key} still has it before pulling`);
    await pullClean(p.id, key);
    assert.equal((await working(p.id, key))['style.css'], STARTER['style.css'], `${key} lost it after pulling`);
    assert.equal((await team.newChanges(await ctxFor(p.id, key))).count, 0);
  }
});

test('undo is refused for students, for a pull request that is not merged, and for one already undone', async () => {
  const p = await newProject();
  const maya = await land(p.id, 'maya', 'style.css', `h1 { color: green; } /* ${TAG} */\n`, 'Green headings for the menu');
  await edit(p.id, 'dev', 'script.js', `console.log('open ${TAG}');\n`);
  const open = await propose(p.id, 'dev', 'Still waiting for review');

  for (const as of ['maya', 'dev', 'rae']) {
    assert.equal((await call('GET', `/team/${p.id}/pr/${maya.pr.id}/undo`, { as })).status, 403, as);
    const main = await mainOf(p.id);
    assert.equal((await call('POST', `/team/${p.id}/pr/${maya.pr.id}/undo`, { as, json: { mainHead: main.head_commit_id } })).status, 403, as);
    const page = await call('GET', `/team/${p.id}/pr/${maya.pr.id}`, { as });
    assert.ok(!page.text.includes('id="undo-btn"'), `${as} sees no Undo button`);
  }
  const notMerged = await call('POST', `/team/${p.id}/pr/${open.id}/undo`, { as: 'teacher', json: { mainHead: (await mainOf(p.id)).head_commit_id } });
  assert.equal(notMerged.status, 409);
  assert.equal((await call('GET', `/team/${p.id}/pr/${open.id}`, { as: 'teacher' })).text.includes('id="undo-btn"'), false);
  assert.equal((await call('GET', `/team/${p.id}/pr/${maya.pr.id}`, { as: 'teacher' })).text.includes('id="undo-btn"'), true);

  assert.equal((await undoViaRoutes(p.id, maya.pr.id)).done.status, 200);
  const twice = await call('POST', `/team/${p.id}/pr/${maya.pr.id}/undo`, { as: 'teacher', json: { mainHead: (await mainOf(p.id)).head_commit_id } });
  assert.equal(twice.status, 409);
  assert.equal((await call('GET', `/team/${p.id}/pr/${maya.pr.id}/undo`, { as: 'teacher' })).status, 409);
  const { rows } = await pool.query("SELECT COUNT(*)::int AS n FROM team_events WHERE project_id = $1 AND type = 'pr_undone'", [p.id]);
  assert.equal(rows[0].n, 1);
  assert.equal((await call('POST', `/team/${p.id}/pr/999999999/undo`, { as: 'teacher', json: { mainHead: 1 } })).status, 404);
});

test('before-state: a fast-forward uses its base; a merge commit uses its first parent', async () => {
  const p = await newProject();
  const ff = await land(p.id, 'maya', 'style.css', `h1 { color: green; } /* ${TAG} */\n`, 'Green headings for the menu');
  const mc = await land(p.id, 'dev', 'script.js', `console.log('mc ${TAG}');\n`, 'A merge commit change');
  assert.equal(await team.commitBeforeMerge(ff.pr), ff.pr.base_commit_id);
  const { rows: [merge] } = await pool.query('SELECT parent_ids FROM commits WHERE id = $1', [mc.pr.merged_commit_id]);
  assert.equal(await team.commitBeforeMerge(mc.pr), merge.parent_ids[0]);
  assert.equal(merge.parent_ids[0], ff.pr.merged_commit_id, 'main before the merge was the fast-forward');
});
