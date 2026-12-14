// Tests for reviewing and merging pull requests (lib/team/review.js and the
// review routes in routes/team.js), milestone 5. Runs against the local
// database in .env (never production: it refuses a remote host).
//
// Testing rule: this only creates and deletes records it created itself: its
// own users (google_id 'team-test-<tag>-...') and team projects. At the end it
// deletes those team projects (which removes their branches, working files,
// commits, pull requests, reviews, comments, reads and events), the blobs it
// wrote that are unreferenced and newer than the run, then its users' pr_reads
// rows and the users themselves.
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
  throw new Error('team-review tests only run against a local database');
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

const t = s => `${s} /* ${TAG} */\n`;
const track = c => { made.hashes.add(hashContent(team.normalizeContent(c))); return c; };

// Starter files with several lines, so two students can change different
// lines of the same file without conflicting.
const STARTER = {
  'index.html': ['<h1>Home</h1>', '<p>one</p>', '<p>two</p>', '<p>three</p>', '<p>four</p>', `<!-- ${TAG} -->`].join('\n') + '\n',
  'style.css': t('h1 { color: red; }'),
  'script.js': t('console.log(1);'),
};

async function newProject(title = `Review test ${TAG}`) {
  for (const c of Object.values(STARTER)) track(c);
  const p = await team.createProject({ title, teacherId: users.teacher.id, starterFiles: STARTER });
  made.projects.push(p.id);
  return p;
}
async function addMember(projectId, key, roles) {
  await team.addMember({ projectId, userId: users[key].id, actorId: users.teacher.id });
  if (roles) await team.setRoles({ projectId, userId: users[key].id, roles, actorId: users.teacher.id });
}
const ctxFor = (projectId, key) => team.membership(projectId, users[key].id);
async function edit(projectId, key, filePath, content) {
  await team.saveWorkingFile(await ctxFor(projectId, key), filePath, track(content));
}
async function propose(projectId, key, message) {
  return (await team.propose({ projectId, userId: users[key].id, message })).pr;
}
const replaceLine = (n, text) => STARTER['index.html'].split('\n').map((l, i) => (i === n ? text : l)).join('\n');

const count = async (sql, params) => Number((await pool.query(sql, params)).rows[0].n);
const mainOf = async projectId =>
  (await pool.query('SELECT b.* FROM branches b JOIN team_projects p ON p.main_branch_id = b.id WHERE p.id = $1', [projectId])).rows[0];
const branchOf = async (projectId, key) =>
  (await pool.query('SELECT * FROM branches WHERE project_id = $1 AND owner_user_id = $2', [projectId, users[key].id])).rows[0];
const prRow = async id => (await pool.query('SELECT * FROM pull_requests WHERE id = $1', [id])).rows[0];

// Every branch pointer and every working file in a project, to prove a
// refused merge (or any merge) left them alone.
async function snapshot(projectId) {
  const { rows: branches } = await pool.query(
    'SELECT id, head_commit_id, pushed_commit_id, base_commit_id FROM branches WHERE project_id = $1 ORDER BY id', [projectId]);
  const { rows: files } = await pool.query(`
    SELECT w.branch_id, w.path, w.content, w.updated_at FROM working_files w JOIN branches b ON b.id = w.branch_id
    WHERE b.project_id = $1 ORDER BY w.branch_id, w.path`, [projectId]);
  const commits = await count('SELECT COUNT(*) AS n FROM commits WHERE project_id = $1', [projectId]);
  return JSON.stringify({ branches, files, commits });
}
async function workingFilesOnly(projectId) {
  const { rows } = await pool.query(`
    SELECT w.branch_id, w.path, w.content, w.updated_at FROM working_files w JOIN branches b ON b.id = w.branch_id
    WHERE b.project_id = $1 ORDER BY w.branch_id, w.path`, [projectId]);
  return JSON.stringify(rows);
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
// Approve through the route, with the heads a fresh page would send.
async function approve(projectId, prId, as, extra = {}) {
  const pr = await prRow(prId);
  const main = await mainOf(projectId);
  return call('POST', `/team/${projectId}/pr/${prId}/approve`, {
    as, json: { mainHead: main.head_commit_id, prHead: pr.head_commit_id, ranProgram: true, ...extra },
  });
}

test.before(async () => {
  await makeUser('teacher', 'Test Teacher', 'teacher');
  await makeUser('maya', 'Maya Test', 'student');  // contributor
  await makeUser('dev', 'Dev Test', 'student');    // contributor
  await makeUser('rae', 'Rae Reviewer', 'student'); // reviewer only
  await makeUser('kai', 'Kai Both', 'student');    // contributor and reviewer
  await makeUser('out', 'Outsider Test', 'student');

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

// A project with maya and dev (contributors), rae (reviewer only) and kai
// (both).
async function teamProject(title) {
  const p = await newProject(title);
  await addMember(p.id, 'maya');
  await addMember(p.id, 'dev');
  await addMember(p.id, 'rae', ['reviewer']);
  await addMember(p.id, 'kai', ['contributor', 'reviewer']);
  return p;
}

// ── Who can do what ──

test('permissions: queue, viewing, commenting and deciding follow the table', async () => {
  const p = await teamProject();
  await edit(p.id, 'maya', 'style.css', t('h1 { color: blue; }'));
  const mayaPr = await propose(p.id, 'maya', 'Blue headings for the menu');
  await edit(p.id, 'kai', 'script.js', t('console.log(2);'));
  const kaiPr = await propose(p.id, 'kai', 'Log two instead of one');

  // The queue: reviewers and the teacher only; never-members get 404.
  assert.equal((await call('GET', `/team/${p.id}/reviews`, { as: 'rae' })).status, 200);
  assert.equal((await call('GET', `/team/${p.id}/reviews`, { as: 'kai' })).status, 200);
  assert.equal((await call('GET', `/team/${p.id}/reviews`, { as: 'teacher' })).status, 200);
  assert.equal((await call('GET', `/team/${p.id}/reviews`, { as: 'maya' })).status, 403);
  assert.equal((await call('GET', `/team/${p.id}/reviews`, { as: 'out' })).status, 404);

  // Any member can view any pull request and comment on it.
  for (const who of ['maya', 'dev', 'rae', 'kai', 'teacher']) {
    assert.equal((await call('GET', `/team/${p.id}/pr/${kaiPr.id}`, { as: who })).status, 200, `${who} can view`);
  }
  assert.equal((await call('GET', `/team/${p.id}/pr/${kaiPr.id}`, { as: 'out' })).status, 404);
  const c = await call('POST', `/team/${p.id}/pr/${kaiPr.id}/comments`, { as: 'dev', json: { body: 'Why two?' } });
  assert.equal(c.status, 200);

  // A contributor who isn't a reviewer can't decide, even by calling the routes.
  for (const route of ['approve', 'changes', 'decline']) {
    const r = route === 'approve' ? await approve(p.id, kaiPr.id, 'dev') :
      await call('POST', `/team/${p.id}/pr/${kaiPr.id}/${route}`, { as: 'dev', json: { comment: 'Nope, not like this.' } });
    assert.equal(r.status, 403, `contributor ${route}`);
  }

  // A reviewer can never review their own pull request.
  const ownPage = await call('GET', `/team/${p.id}/pr/${kaiPr.id}`, { as: 'kai' });
  assert.ok(!ownPage.text.includes('id="approve-btn"'), 'no approve button on your own pull request');
  for (const route of ['approve', 'changes', 'decline']) {
    const r = route === 'approve' ? await approve(p.id, kaiPr.id, 'kai') :
      await call('POST', `/team/${p.id}/pr/${kaiPr.id}/${route}`, { as: 'kai', json: { comment: 'Looks fine to me.' } });
    assert.equal(r.status, 403, `own ${route}`);
  }
  assert.equal((await prRow(kaiPr.id)).status, 'open');
  // Own pull requests are listed in the queue, marked.
  const queue = await team.reviewQueue(await team.reviewAccess(p.id, users.kai));
  assert.equal(queue.find(x => x.id === kaiPr.id).mine, true);
  assert.equal(queue.find(x => x.id === mayaPr.id).mine, false);

  // The reviewer sees the controls on someone else's.
  assert.ok((await call('GET', `/team/${p.id}/pr/${mayaPr.id}`, { as: 'rae' })).text.includes('id="approve-btn"'));

  // A removed member: their own pull request read-only; nobody else's.
  await team.removeMember({ projectId: p.id, userId: users.maya.id, actorId: users.teacher.id });
  assert.equal((await call('GET', `/team/${p.id}/pr/${mayaPr.id}`, { as: 'maya' })).status, 200);
  assert.equal((await call('GET', `/team/${p.id}/pr/${kaiPr.id}`, { as: 'maya' })).status, 403);
  assert.equal((await call('POST', `/team/${p.id}/pr/${mayaPr.id}/comments`, { as: 'maya', json: { body: 'Still here' } })).status, 403);

  // The teacher reaches the review pages but not the student-only ones.
  assert.equal((await call('GET', `/team/${p.id}`, { as: 'teacher' })).status, 404);
  assert.equal((await call('GET', `/team/${p.id}/branch`, { as: 'teacher' })).status, 404);
});

test('ask for changes and decline need a comment; only the teacher overrides another reviewer', async () => {
  const p = await teamProject();
  await edit(p.id, 'maya', 'style.css', t('h1 { color: green; }'));
  const pr = await propose(p.id, 'maya', 'Green headings everywhere');

  for (const route of ['changes', 'decline']) {
    const r = await call('POST', `/team/${p.id}/pr/${pr.id}/${route}`, { as: 'rae', json: { comment: '   ' } });
    assert.equal(r.status, 400, `${route} without a comment`);
  }
  assert.equal((await prRow(pr.id)).status, 'open');

  const r = await call('POST', `/team/${p.id}/pr/${pr.id}/changes`, { as: 'rae', json: { comment: 'Green is hard to read.', prHead: pr.head_commit_id } });
  assert.equal(r.status, 200);
  assert.equal((await prRow(pr.id)).status, 'changes_requested');

  // Another reviewer can't act on it now; the teacher can.
  assert.equal((await approve(p.id, pr.id, 'kai')).status, 403);
  assert.equal((await call('POST', `/team/${p.id}/pr/${pr.id}/decline`, { as: 'kai', json: { comment: 'Agree, no.' } })).status, 403);

  // The author sees the comment pinned.
  const view = await team.studentPrView(await ctxFor(p.id, 'maya'), await prRow(pr.id));
  assert.equal(view.status, 'changes_requested');
  assert.equal(view.pinned.body, 'Green is hard to read.');
  assert.equal(view.pinned.who, 'Rae Reviewer');

  // Proposing again puts it back in the queue, tagged Updated for Rae.
  await edit(p.id, 'maya', 'style.css', t('h1 { color: darkgreen; }'));
  await propose(p.id, 'maya', 'Darker green, easier to read');
  assert.equal((await prRow(pr.id)).status, 'open');
  const raeQueue = await team.reviewQueue(await team.reviewAccess(p.id, users.rae));
  assert.equal(raeQueue.find(x => x.id === pr.id).updated, true);
  const kaiQueue = await team.reviewQueue(await team.reviewAccess(p.id, users.kai));
  assert.equal(kaiQueue.find(x => x.id === pr.id).updated, false, 'Kai never decided on it');
  assert.equal((await team.studentPrView(await ctxFor(p.id, 'maya'), await prRow(pr.id))).pinned, null);

  // The teacher acts on one a student reviewer asked for changes on.
  await call('POST', `/team/${p.id}/pr/${pr.id}/changes`, { as: 'rae', json: { comment: 'Still too light.' } });
  assert.equal((await approve(p.id, pr.id, 'teacher')).status, 200);
  assert.equal((await prRow(pr.id)).status, 'merged');
});

test('approve needs the preview opened, and is refused if main or the pull request moved', async () => {
  const p = await teamProject();
  await edit(p.id, 'maya', 'style.css', t('h1 { color: purple; }'));
  const pr = await propose(p.id, 'maya', 'Purple headings please');

  assert.equal((await approve(p.id, pr.id, 'rae', { ranProgram: false })).status, 400);
  const page = (await call('GET', `/team/${p.id}/pr/${pr.id}`, { as: 'rae' })).text;
  assert.match(page, /id="approve-btn" disabled/, 'Approve starts disabled');

  // Main moves while Rae has the page open.
  const seenMain = (await mainOf(p.id)).head_commit_id;
  await edit(p.id, 'dev', 'script.js', t('console.log("dev");'));
  const devPr = await propose(p.id, 'dev', 'Dev logs his name');
  assert.equal((await approve(p.id, devPr.id, 'kai')).status, 200);
  const before = await snapshot(p.id);
  const stale = await approve(p.id, pr.id, 'rae', { mainHead: seenMain });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.reload, true);
  assert.match(stale.body.error, /Main changed while you were reviewing/);
  assert.equal(await snapshot(p.id), before);

  // The pull request moves while Rae has it open.
  const seenHead = (await prRow(pr.id)).head_commit_id;
  await edit(p.id, 'maya', 'style.css', t('h1 { color: rebeccapurple; }'));
  await propose(p.id, 'maya', 'A nicer purple for headings');
  const moved = await approve(p.id, pr.id, 'rae', { prHead: seenHead });
  assert.equal(moved.status, 409);
  assert.equal(moved.body.reload, true);
  assert.equal((await prRow(pr.id)).status, 'open');
});

// ── Merging ──

test('fast-forward: main moves to the pull request head; the author is not behind', async () => {
  const p = await teamProject();
  await edit(p.id, 'maya', 'style.css', t('h1 { color: orange; }'));
  const pr = await propose(p.id, 'maya', 'Orange headings for fall');
  const working = await workingFilesOnly(p.id);
  const commitsBefore = await count('SELECT COUNT(*) AS n FROM commits WHERE project_id = $1', [p.id]);

  assert.equal((await approve(p.id, pr.id, 'rae', { comment: 'Nice.' })).status, 200);
  const main = await mainOf(p.id);
  const done = await prRow(pr.id);
  assert.equal(main.head_commit_id, pr.head_commit_id);
  assert.equal(main.pushed_commit_id, pr.head_commit_id);
  assert.equal(done.status, 'merged');
  assert.equal(done.merged_commit_id, pr.head_commit_id);
  assert.equal((await branchOf(p.id, 'maya')).base_commit_id, pr.head_commit_id, "author's base moves to main's new head");
  assert.equal(await count('SELECT COUNT(*) AS n FROM commits WHERE project_id = $1', [p.id]), commitsBefore, 'no new commit');
  assert.equal(await workingFilesOnly(p.id), working, 'no working files changed');
  const { rows: [review] } = await pool.query('SELECT * FROM pr_reviews WHERE pr_id = $1', [pr.id]);
  assert.equal(review.decision, 'approve');
  assert.equal(review.ran_program, true);
  assert.equal(review.reviewer_id, users.rae.id);

  // Merged is shown to the author once.
  const ctx = await ctxFor(p.id, 'maya');
  assert.equal((await team.studentPrView(ctx, done)).mergedNotice, true);
  assert.equal((await team.studentPrView(ctx, done)).mergedNotice, false);
  // The next proposal starts a new pull request.
  await edit(p.id, 'maya', 'style.css', t('h1 { color: brown; }'));
  const next = await propose(p.id, 'maya', 'Brown headings this time');
  assert.notEqual(next.id, pr.id);
});

test('merge commit: main changed in other lines, so both changes land with two parents', async () => {
  const p = await teamProject();
  await edit(p.id, 'maya', 'index.html', replaceLine(1, '<p>ONE by Maya</p>'));
  const mayaPr = await propose(p.id, 'maya', 'Maya edits line one');
  await edit(p.id, 'dev', 'index.html', replaceLine(4, '<p>FOUR by Dev</p>'));
  const devPr = await propose(p.id, 'dev', 'Dev edits line four');

  assert.equal((await approve(p.id, mayaPr.id, 'rae')).status, 200);
  const mainAfterFirst = (await mainOf(p.id)).head_commit_id;
  const devBase = (await branchOf(p.id, 'dev')).base_commit_id;
  const working = await workingFilesOnly(p.id);

  // Kai sees no Needs pull tag: it merges cleanly.
  const q = await team.reviewQueue(await team.reviewAccess(p.id, users.kai));
  assert.equal(q.find(x => x.id === devPr.id).needsPull, false);

  assert.equal((await approve(p.id, devPr.id, 'kai')).status, 200);
  const main = await mainOf(p.id);
  const { rows: [merge] } = await pool.query('SELECT * FROM commits WHERE id = $1', [main.head_commit_id]);
  assert.deepEqual(merge.parent_ids, [mainAfterFirst, devPr.head_commit_id]);
  assert.deepEqual(merge.author_ids, [users.dev.id]);
  assert.equal(merge.message, `Merge pull request #${devPr.id}: Dev edits line four`);
  assert.equal(merge.branch_id, main.id);
  const files = await team.readCommitFiles(main.head_commit_id);
  assert.ok(files['index.html'].includes('ONE by Maya') && files['index.html'].includes('FOUR by Dev'));
  assert.equal((await prRow(devPr.id)).merged_commit_id, merge.id);
  assert.equal((await branchOf(p.id, 'dev')).base_commit_id, devBase, "after a merge commit the author's base stays");
  assert.equal(await workingFilesOnly(p.id), working, 'no working files changed');
});

test('conflict: same lines changed, so nothing is written and it needs a pull by its author', async () => {
  const p = await teamProject();
  await edit(p.id, 'maya', 'index.html', replaceLine(2, '<p>TWO by Maya</p>'));
  const mayaPr = await propose(p.id, 'maya', 'Maya rewrites line two');
  await edit(p.id, 'dev', 'index.html', replaceLine(2, '<p>TWO by Dev</p>'));
  const devPr = await propose(p.id, 'dev', 'Dev rewrites line two');
  assert.equal((await approve(p.id, mayaPr.id, 'rae')).status, 200);

  const queue = await team.reviewQueue(await team.reviewAccess(p.id, users.rae));
  assert.equal(queue.find(x => x.id === devPr.id).needsPull, true);
  const page = await call('GET', `/team/${p.id}/pr/${devPr.id}`, { as: 'rae' });
  assert.ok(page.text.includes("This change can't be merged until its author pulls"));
  assert.ok(page.text.includes('"withChange":null'), 'no merged files are sent for a conflicted merge');

  const before = await snapshot(p.id);
  const r = await approve(p.id, devPr.id, 'rae');
  assert.equal(r.status, 409);
  assert.equal(r.body.needsPull, true);
  assert.match(r.body.error, /Needs pull by author/);
  assert.equal(await snapshot(p.id), before, 'main, every branch, every working file and the commits are unchanged');
  const done = await prRow(devPr.id);
  assert.equal(done.status, 'open');
  assert.equal(done.merged_commit_id, null);
  assert.equal(await count("SELECT COUNT(*) AS n FROM pr_reviews WHERE pr_id = $1 AND decision = 'approve'", [devPr.id]), 0);
  assert.equal(await count("SELECT COUNT(*) AS n FROM team_events WHERE pr_id = $1 AND type = 'merge_blocked'", [devPr.id]), 1);

  // The author is told.
  const view = await team.studentPrView(await ctxFor(p.id, 'dev'), done);
  assert.equal(view.needsPull, true);
});

test('mergePreview never returns files for a conflicted merge (section 1)', async () => {
  const p = await teamProject();
  await edit(p.id, 'maya', 'style.css', t('h1 { color: teal; }'));
  const a = await propose(p.id, 'maya', 'Teal headings for all');
  await edit(p.id, 'dev', 'style.css', t('h1 { color: navy; }'));
  const b = await propose(p.id, 'dev', 'Navy headings for all');
  await approve(p.id, a.id, 'rae');
  const preview = await team.mergePreview(await prRow(b.id), (await mainOf(p.id)).head_commit_id);
  assert.ok(preview.conflicts.length > 0);
  assert.equal(preview.files, null);
});

// ── Decline, reopen ──

test('decline and reopen: the teacher reopens unless a newer pull request is open', async () => {
  const p = await teamProject();
  await edit(p.id, 'maya', 'script.js', t('alert("hi");'));
  const pr = await propose(p.id, 'maya', 'Say hi when the page opens');
  assert.equal((await call('POST', `/team/${p.id}/pr/${pr.id}/decline`, { as: 'rae', json: { comment: 'Popups annoy visitors.' } })).status, 200);
  assert.equal((await prRow(pr.id)).status, 'declined');

  const view = await team.studentPrView(await ctxFor(p.id, 'maya'), await prRow(pr.id));
  assert.equal(view.status, 'declined');
  assert.equal(view.pinned.body, 'Popups annoy visitors.');

  // Students can't reopen; the teacher can.
  assert.equal((await call('POST', `/team/${p.id}/pr/${pr.id}/reopen`, { as: 'rae', json: {} })).status, 403);
  assert.equal((await call('POST', `/team/${p.id}/pr/${pr.id}/reopen`, { as: 'teacher', json: {} })).status, 200);
  assert.equal((await prRow(pr.id)).status, 'open');

  // Declined again, then Maya proposes a new one: reopening would make two.
  await call('POST', `/team/${p.id}/pr/${pr.id}/decline`, { as: 'teacher', json: { comment: 'Still a popup.' } });
  await edit(p.id, 'maya', 'script.js', t('console.log("hi");'));
  const newer = await propose(p.id, 'maya', 'Log hi instead of a popup');
  assert.notEqual(newer.id, pr.id);
  const r = await call('POST', `/team/${p.id}/pr/${pr.id}/reopen`, { as: 'teacher', json: {} });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /newer change/);
  assert.equal(await count(`SELECT COUNT(*) AS n FROM pull_requests WHERE branch_id = $1 AND status IN ('open', 'changes_requested')`, [pr.branch_id]), 1);
});

// ── Threads, unread counts, timeline ──

test('the thread holds comments and decisions in time order; opening it clears unread', async () => {
  const p = await teamProject();
  await edit(p.id, 'maya', 'style.css', t('h1 { color: gold; }'));
  const pr = await propose(p.id, 'maya', 'Gold headings for the specials');
  await team.addComment({ projectId: p.id, prId: pr.id, user: users.dev, body: 'Gold on white is hard to see.' });
  await team.addComment({ projectId: p.id, prId: pr.id, user: users.maya, body: 'I can add a shadow.' });
  await team.decide({ projectId: p.id, prId: pr.id, user: users.rae, decision: 'changes', comment: 'Add the shadow, please.' });

  const thread = await team.prThread(pr.id);
  assert.deepEqual(thread.map(x => x.kind === 'decision' ? `${x.who}:${x.decision}` : `${x.who}:${x.body}`), [
    'Dev Test:Gold on white is hard to see.', 'Maya Test:I can add a shadow.', 'Rae Reviewer:changes',
  ]);

  // Maya's own comment doesn't count as unread for her.
  assert.equal((await team.unreadCounts([pr.id], users.maya.id))[pr.id], 2);
  assert.equal((await team.studentPrView(await ctxFor(p.id, 'maya'), await prRow(pr.id))).unread, 2);
  const page = await call('GET', `/team/${p.id}/pr/${pr.id}`, { as: 'maya' });
  assert.ok(page.text.includes('Rae Reviewer asked for changes'));
  assert.equal((await team.unreadCounts([pr.id], users.maya.id))[pr.id], 0);
  assert.equal((await team.unreadCounts([pr.id], users.kai.id))[pr.id], 3);

  // The teacher's name shows as "Teacher" to students, in the thread and timeline.
  await team.addComment({ projectId: p.id, prId: pr.id, user: users.teacher, body: 'Good discussion.' });
  assert.equal((await team.prThread(pr.id)).at(-1).who, 'Teacher');

  const home = (await call('GET', `/team/${p.id}`, { as: 'kai' })).text;
  for (const line of ['Dev Test commented on Maya Test&#39;s change', 'Maya Test commented on their own change',
    'Rae Reviewer asked for changes on Maya Test&#39;s change', 'Teacher commented on Maya Test&#39;s change']) {
    assert.ok(home.includes(line), `timeline: ${line}`);
  }
  assert.ok(!home.includes('Test Teacher'), "students don't see the teacher's name");

  await edit(p.id, 'maya', 'style.css', t('h1 { color: gold; text-shadow: 1px 1px #333; }'));
  await propose(p.id, 'maya', 'Gold with a shadow now');
  await approve(p.id, pr.id, 'teacher');
  const after = (await call('GET', `/team/${p.id}`, { as: 'kai' })).text;
  assert.ok(after.includes('Teacher merged Maya Test&#39;s change into main'));
});

// ── Security ──

test('comments, titles and file contents are escaped; previews are sandboxed', async () => {
  const evil = '<script>alert(1)</script>';
  const p = await teamProject(`Team ${evil}`);
  await edit(p.id, 'maya', 'index.html', `<p>${evil}</p><script>fetch('/admin/teams')</script>\n</script><script>alert(2)</script>`);
  const pr = await propose(p.id, 'maya', `Adds ${evil} to the page`);
  await team.addComment({ projectId: p.id, prId: pr.id, user: users.dev, body: `Careful: ${evil}` });
  await team.decide({ projectId: p.id, prId: pr.id, user: users.rae, decision: 'changes', comment: `No ${evil} please` });

  for (const [who, urlPath] of [['rae', `/team/${p.id}/pr/${pr.id}`], ['teacher', `/team/${p.id}/pr/${pr.id}`],
    ['rae', `/team/${p.id}/reviews`], ['maya', `/team/${p.id}`], ['maya', `/team/${p.id}/branch`], ['teacher', `/admin/teams/${p.id}`]]) {
    const r = await call('GET', urlPath, { as: who });
    assert.equal(r.status, 200, urlPath);
    assert.ok(!r.text.includes(evil), `no raw script on ${urlPath}`);
    assert.ok(!r.text.includes('</script><script>alert(2)'), `file contents can't close a script tag on ${urlPath}`);
    assert.ok(!/allow-same-origin/.test(r.text), `no preview gets the app origin on ${urlPath}`);
  }
  const page = (await call('GET', `/team/${p.id}/pr/${pr.id}`, { as: 'rae' })).text;
  assert.ok(page.includes('Careful: &lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.match(page, /<iframe id="pr-preview"[^>]*sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox"/);
  assert.ok(page.includes('<script src="/js/preview-frame.js"></script>') && page.includes('<script src="/js/preview-doc.js"></script>'));
});
