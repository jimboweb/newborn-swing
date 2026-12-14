// Tests for Pull and conflicts (lib/team/pull.js, the Propose changes in
// lib/team/branch.js and the pull routes in routes/team.js), milestone 6.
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
  throw new Error('team-pull tests only run against a local database');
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
const CSS = ['h1 { color: red; }', 'p { color: black; }', 'a { color: blue; }', 'li { color: gray; }', `/* ${TAG} */`].join('\n') + '\n';
const STARTER = {
  'index.html': `<h1>Home ${TAG}</h1>\n<p>Welcome</p>\n`,
  'style.css': CSS,
  'script.js': `console.log('${TAG}');\n`,
};
const cssLine = (n, text) => CSS.split('\n').map((l, i) => (i === n ? text : l)).join('\n');

async function newProject() {
  for (const c of Object.values(STARTER)) track(c);
  const p = await team.createProject({ title: `Pull test ${TAG}`, teacherId: users.teacher.id, starterFiles: STARTER });
  made.projects.push(p.id);
  for (const key of ['maya', 'dev']) await team.addMember({ projectId: p.id, userId: users[key].id, actorId: users.teacher.id });
  await team.addMember({ projectId: p.id, userId: users.rae.id, actorId: users.teacher.id });
  await team.setRoles({ projectId: p.id, userId: users.rae.id, roles: ['reviewer'], actorId: users.teacher.id });
  return p;
}
const ctxFor = (projectId, key) => team.membership(projectId, users[key].id);
async function edit(projectId, key, filePath, content) {
  await team.saveWorkingFile(await ctxFor(projectId, key), filePath, track(content));
}
const propose = async (projectId, key, message) => (await team.propose({ projectId, userId: users[key].id, message })).pr;
const pull = (projectId, key) => team.startPull({ projectId, userId: users[key].id });
const resolve = (projectId, key, started, resolutions) =>
  team.resolvePull({ projectId, userId: users[key].id, mainHead: started.mainHead, token: started.token, resolutions });
const mainOf = async projectId =>
  (await pool.query('SELECT b.* FROM branches b JOIN team_projects p ON p.main_branch_id = b.id WHERE p.id = $1', [projectId])).rows[0];
const branchOf = async (projectId, key) =>
  (await pool.query('SELECT * FROM branches WHERE project_id = $1 AND owner_user_id = $2', [projectId, users[key].id])).rows[0];
const prRow = async id => (await pool.query('SELECT * FROM pull_requests WHERE id = $1', [id])).rows[0];
const working = async (projectId, key) => team.readWorkingFiles((await branchOf(projectId, key)).id);
const mainFiles = async projectId => team.readCommitFiles((await mainOf(projectId)).head_commit_id);
async function approve(projectId, prId, key = 'rae') {
  const pr = await prRow(prId);
  return team.approveAndMerge({
    projectId, prId, user: users[key], mainHeadSeen: (await mainOf(projectId)).head_commit_id,
    prHeadSeen: pr.head_commit_id, ranProgram: true,
  });
}
// The branch's working files with updated_at, and its pointers: what a
// written-nothing check compares.
async function branchSnapshot(projectId, key) {
  const b = await branchOf(projectId, key);
  const { rows } = await pool.query('SELECT path, content, updated_at FROM working_files WHERE branch_id = $1 ORDER BY path', [b.id]);
  return JSON.stringify({ head: b.head_commit_id, base: b.base_commit_id, rows });
}

// What the conflict screen sends: each line conflict rebuilt from its chunks
// with one choice for every region (as public/js/team-conflicts.js does).
function rebuild(conflict, choose) {
  const lines = [];
  for (const chunk of conflict.chunks) {
    if (chunk.lines) lines.push(...chunk.lines);
    else lines.push(...choose(conflict.regions[chunk.region]));
  }
  return lines.join('\n');
}
const keepBoth = r => r.theirs.concat(r.ours);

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

test.before(async () => {
  await makeUser('teacher', 'Test Teacher', 'teacher');
  await makeUser('maya', 'Maya Test', 'student');
  await makeUser('dev', 'Dev Test', 'student');
  await makeUser('rae', 'Rae Reviewer', 'student');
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

// ── Pull without conflicts, and the new-changes count ──

test('clean pull: both students end up with both changes; unproposed edits survive', async () => {
  const p = await newProject();
  await edit(p.id, 'maya', 'style.css', cssLine(0, 'h1 { color: green; }'));
  const mayaPr = await propose(p.id, 'maya', 'Green headings, please');
  await edit(p.id, 'dev', 'script.js', track(`console.log('dev ${TAG}');\n`));
  const devPr = await propose(p.id, 'dev', 'Dev logs his own line');

  // Nobody is behind yet.
  assert.equal((await team.newChanges(await ctxFor(p.id, 'dev'))).behind, false);
  assert.equal((await pull(p.id, 'dev')).upToDate, true);

  const ff = await approve(p.id, mayaPr.id);
  assert.equal(ff.fastForward, true);
  // After the fast-forward: Dev is 1 behind; Maya's base moved, so she isn't.
  let devBehind = await team.newChanges(await ctxFor(p.id, 'dev'));
  assert.equal(devBehind.count, 1);
  assert.deepEqual(devBehind.list.map(x => [x.title, x.author, x.mine]), [['Green headings, please', 'Maya Test', false]]);
  assert.equal((await team.newChanges(await ctxFor(p.id, 'maya'))).behind, false);

  const mc = await approve(p.id, devPr.id);
  assert.equal(mc.fastForward, false);
  // After the merge commit: Dev sees both (his own marked as his); Maya sees Dev's.
  devBehind = await team.newChanges(await ctxFor(p.id, 'dev'));
  assert.equal(devBehind.count, 2);
  assert.deepEqual(devBehind.list.map(x => x.mine), [false, true]);
  const mayaBehind = await team.newChanges(await ctxFor(p.id, 'maya'));
  assert.equal(mayaBehind.count, 1);
  assert.equal(mayaBehind.list[0].title, 'Dev logs his own line');

  // Maya has an unproposed edit when she pulls: it survives.
  await edit(p.id, 'maya', 'index.html', track(`<h1>Home ${TAG}</h1>\n<p>Welcome to Maya's place</p>\n`));
  assert.deepEqual(await pull(p.id, 'maya'), { pulled: true });
  const mayaFiles = await working(p.id, 'maya');
  assert.ok(mayaFiles['style.css'].includes('green'));
  assert.ok(mayaFiles['script.js'].includes('dev'));
  assert.ok(mayaFiles['index.html'].includes("Maya's place"), 'unproposed edit kept');
  assert.deepEqual(await pull(p.id, 'dev'), { pulled: true });
  const devFiles = await working(p.id, 'dev');
  assert.ok(devFiles['style.css'].includes('green') && devFiles['script.js'].includes('dev'));

  // Bases are main's head; nobody is behind; no commit was made by pulling.
  const main = await mainOf(p.id);
  for (const key of ['maya', 'dev']) {
    assert.equal((await branchOf(p.id, key)).base_commit_id, main.head_commit_id);
    const nc = await team.newChanges(await ctxFor(p.id, key));
    assert.equal(nc.behind, false);
    assert.equal(nc.count, 0);
  }
  const { rows: events } = await pool.query("SELECT actor_id FROM team_events WHERE project_id = $1 AND type = 'pulled_main'", [p.id]);
  assert.equal(events.length, 2);

  // Maya's own changes after the pull: only her index.html edit, not
  // Dev's script.js or her already-merged style.css.
  const { changes } = await team.branchChanges(await ctxFor(p.id, 'maya'));
  assert.deepEqual(changes.map(c => c.path), ['index.html']);
  assert.ok(!changes[0].before.includes("Maya's place"), "compared with main's version");

  // Her next proposal has two parents; its base is main's head; it fast-forwards.
  const before = await branchOf(p.id, 'maya');
  const next = await propose(p.id, 'maya', 'A warmer welcome line');
  const { rows: [commit] } = await pool.query('SELECT * FROM commits WHERE id = $1', [next.head_commit_id]);
  assert.deepEqual(commit.parent_ids, [before.head_commit_id, main.head_commit_id]);
  assert.equal(next.base_commit_id, main.head_commit_id);
  assert.equal((await approve(p.id, next.id)).fastForward, true);
  const prCommits = await team.pullRequestCommits(await prRow(next.id));
  assert.equal(prCommits.at(-1).brought_in_main, true);
});

// ── Conflicts ──

test('needs pull: same line of style.css; the author pulls, resolves, proposes, and it merges', async () => {
  const p = await newProject();
  await edit(p.id, 'maya', 'style.css', cssLine(1, 'p { color: navy; }'));
  const mayaPr = await propose(p.id, 'maya', 'Navy paragraphs for contrast');
  await edit(p.id, 'dev', 'style.css', cssLine(1, 'p { color: maroon; }'));
  const devPr = await propose(p.id, 'dev', 'Maroon paragraphs to match');
  await approve(p.id, mayaPr.id);
  await assert.rejects(approve(p.id, devPr.id), e => e.code === 'needs_pull');
  assert.equal((await team.studentPrView(await ctxFor(p.id, 'dev'), await prRow(devPr.id))).needsPull, true);

  // A reviewer opens the page now, before Dev's new proposal.
  const reviewerSawHead = (await prRow(devPr.id)).head_commit_id;

  const before = await branchSnapshot(p.id, 'dev');
  const started = await pull(p.id, 'dev');
  assert.equal(started.conflicts.length, 1);
  const c = started.conflicts[0];
  assert.equal(c.path, 'style.css');
  assert.equal(c.kind, 'lines');
  assert.deepEqual(c.regions[0].theirs, ['p { color: navy; }']);
  assert.deepEqual(c.regions[0].ours, ['p { color: maroon; }']);
  assert.ok(c.regions[0].before.length && c.regions[0].after.length, 'context lines');
  assert.ok(!JSON.stringify(started).includes('<<<<<<<'), 'no markers in what the screen gets');
  assert.equal(await branchSnapshot(p.id, 'dev'), before, 'conflicts: nothing written');

  await resolve(p.id, 'dev', started, { 'style.css': rebuild(c, r => r.ours) });
  const devFiles = await working(p.id, 'dev');
  assert.ok(devFiles['style.css'].includes('maroon') && !devFiles['style.css'].includes('navy'));
  assert.ok(!Object.values(devFiles).some(f => f.includes('<<<<<<<')));
  assert.equal((await branchOf(p.id, 'dev')).base_commit_id, (await mainOf(p.id)).head_commit_id);

  const updated = await propose(p.id, 'dev', 'Maroon paragraphs, after pulling');
  assert.equal(updated.id, devPr.id, 'the same pull request');
  assert.equal(updated.base_commit_id, (await mainOf(p.id)).head_commit_id);
  const q = await team.reviewQueue(await team.reviewAccess(p.id, users.rae));
  assert.equal(q.find(x => x.id === devPr.id).needsPull, false, 'the tag clears on its own');

  // The reviewer with the old page open is told it changed.
  await assert.rejects(team.approveAndMerge({
    projectId: p.id, prId: devPr.id, user: users.rae, mainHeadSeen: (await mainOf(p.id)).head_commit_id,
    prHeadSeen: reviewerSawHead, ranProgram: true,
  }), e => e.code === 'stale' && /changed while you were reviewing/.test(e.message));

  const merged = await approve(p.id, devPr.id);
  assert.equal(merged.fastForward, true);
  assert.ok((await mainFiles(p.id))['style.css'].includes('maroon'));
});

test('both add lines at the end of a file: Keep both gives main\'s lines, then mine', async () => {
  const p = await newProject();
  await edit(p.id, 'maya', 'style.css', CSS + 'footer { color: gold; }\n');
  await approve(p.id, (await propose(p.id, 'maya', 'Gold footer at the end')).id);
  await edit(p.id, 'dev', 'style.css', CSS + 'nav { color: teal; }\n');

  const started = await pull(p.id, 'dev');
  const c = started.conflicts[0];
  const result = rebuild(c, keepBoth);
  assert.equal(result, CSS + 'footer { color: gold; }\nnav { color: teal; }\n');
  await resolve(p.id, 'dev', started, { 'style.css': result });
  assert.equal((await working(p.id, 'dev'))['style.css'], result);
});

test('changes on neighboring lines are a conflict too', async () => {
  const p = await newProject();
  await edit(p.id, 'maya', 'style.css', cssLine(1, 'p { color: navy; }'));
  await approve(p.id, (await propose(p.id, 'maya', 'Navy paragraphs on line two')).id);
  await edit(p.id, 'dev', 'style.css', cssLine(2, 'a { color: orange; }'));
  const started = await pull(p.id, 'dev');
  assert.equal(started.conflicts.length, 1);
  assert.equal(started.conflicts[0].kind, 'lines');
  // Edit by hand starts with main's lines, then mine, no markers.
  const r = started.conflicts[0].regions[0];
  const handText = r.theirs.concat(r.ours).join('\n');
  assert.ok(handText.includes('navy') && handText.includes('orange') && !handText.includes('<<<'));
  await resolve(p.id, 'dev', started, { 'style.css': rebuild(started.conflicts[0], () => ['p { color: navy; }', 'a { color: orange; }']) });
  const css = (await working(p.id, 'dev'))['style.css'];
  assert.ok(css.includes('navy') && css.includes('orange'));
});

test('file-level conflicts: deleted vs changed both ways, and both added', async () => {
  const p = await newProject();
  // Main deletes script.js; Dev changed it.
  await team.deleteWorkingFile(await ctxFor(p.id, 'maya'), 'script.js');
  await team.createWorkingFile(await ctxFor(p.id, 'maya'), 'menu.html');
  await edit(p.id, 'maya', 'menu.html', track(`<p>Maya's menu ${TAG}</p>\n`));
  await approve(p.id, (await propose(p.id, 'maya', 'Remove script, add a menu')).id);
  await edit(p.id, 'dev', 'script.js', track(`console.log('kept by dev ${TAG}');\n`));
  await team.createWorkingFile(await ctxFor(p.id, 'dev'), 'menu.html');
  await edit(p.id, 'dev', 'menu.html', track(`<p>Dev's menu ${TAG}</p>\n`));

  let started = await pull(p.id, 'dev');
  const byPath = Object.fromEntries(started.conflicts.map(c => [c.path, c]));
  assert.equal(byPath['script.js'].reason, 'deleted-theirs-changed-ours');
  assert.equal(byPath['menu.html'].reason, 'added-differently');
  // Line conflicts can't be deleted, and every path needs a choice.
  await assert.rejects(resolve(p.id, 'dev', started, { 'script.js': null }), /Choose what to keep in menu.html/);
  await assert.rejects(resolve(p.id, 'dev', started, { 'script.js': null, 'menu.html': null }), /can't be deleted/);
  await assert.rejects(resolve(p.id, 'dev', started, { 'script.js': null, 'menu.html': 'x', 'style.css': 'y' }), /didn't have a conflict/);

  // Delete it + Keep both.
  const both = byPath['menu.html'].theirs + byPath['menu.html'].ours;
  await resolve(p.id, 'dev', started, { 'script.js': null, 'menu.html': both });
  let files = await working(p.id, 'dev');
  assert.equal(files['script.js'], undefined);
  assert.ok(files['menu.html'].indexOf("Maya's menu") < files['menu.html'].indexOf("Dev's menu"));

  // The other way round: Dev deleted a file main then changed; Keep main's.
  const p2 = await newProject();
  await edit(p2.id, 'maya', 'index.html', track(`<h1>Home ${TAG}</h1>\n<p>Changed by Maya</p>\n`));
  await approve(p2.id, (await propose(p2.id, 'maya', 'Maya changes the home page')).id);
  await team.deleteWorkingFile(await ctxFor(p2.id, 'dev'), 'index.html');
  started = await pull(p2.id, 'dev');
  assert.equal(started.conflicts[0].reason, 'deleted-ours-changed-theirs');
  await resolve(p2.id, 'dev', started, { 'index.html': started.conflicts[0].theirs });
  files = await working(p2.id, 'dev');
  assert.ok(files['index.html'].includes('Changed by Maya'));
});

test('cancel writes nothing; main or working files moving makes the submit restart', async () => {
  const p = await newProject();
  await edit(p.id, 'maya', 'style.css', cssLine(0, 'h1 { color: green; }'));
  await approve(p.id, (await propose(p.id, 'maya', 'Green headings first')).id);
  await edit(p.id, 'dev', 'style.css', cssLine(0, 'h1 { color: pink; }'));

  // Cancel = just never submitting: the pull wrote nothing.
  const before = await branchSnapshot(p.id, 'dev');
  let started = await pull(p.id, 'dev');
  assert.equal(await branchSnapshot(p.id, 'dev'), before);

  // The working files change in another tab.
  await edit(p.id, 'dev', 'index.html', track(`<h1>Home ${TAG}</h1>\n<p>Other tab</p>\n`));
  const afterEdit = await branchSnapshot(p.id, 'dev');
  await assert.rejects(resolve(p.id, 'dev', started, { 'style.css': rebuild(started.conflicts[0], r => r.ours) }),
    e => e.code === 'restart' && /Your files changed/.test(e.message));
  assert.equal(await branchSnapshot(p.id, 'dev'), afterEdit);

  // Main moves while Dev resolves.
  started = await pull(p.id, 'dev');
  await edit(p.id, 'maya', 'script.js', track(`console.log('maya again ${TAG}');\n`));
  await approve(p.id, (await propose(p.id, 'maya', 'Maya changes the script')).id);
  const r = await call('POST', `/team/${p.id}/branch/pull/resolve`, {
    as: 'dev', json: { mainHead: started.mainHead, token: started.token, resolutions: { 'style.css': rebuild(started.conflicts[0], x => x.ours) } },
  });
  assert.equal(r.status, 409);
  assert.equal(r.body.restart, true);
  assert.match(r.body.error, /Main changed while you were resolving/);
  assert.equal(await branchSnapshot(p.id, 'dev'), afterEdit);

  // Starting again picks up the new main.
  started = await pull(p.id, 'dev');
  assert.equal(started.mainHead, (await mainOf(p.id)).head_commit_id);
  await resolve(p.id, 'dev', started, { 'style.css': rebuild(started.conflicts[0], x => x.ours) });
  const files = await working(p.id, 'dev');
  assert.ok(files['script.js'].includes('maya again') && files['index.html'].includes('Other tab') && files['style.css'].includes('pink'));
});

// ── Security ──

test('only the branch owner pulls, and never on a read-only branch', async () => {
  const p = await newProject();
  await edit(p.id, 'maya', 'style.css', cssLine(0, 'h1 { color: green; }'));
  await approve(p.id, (await propose(p.id, 'maya', 'Green headings again')).id);

  // The routes take no branch id: Maya's pull is always Maya's.
  const devBefore = await branchSnapshot(p.id, 'dev');
  const r = await call('POST', `/team/${p.id}/branch/pull`, { as: 'maya', json: {} });
  assert.equal(r.status, 200);
  assert.equal(await branchSnapshot(p.id, 'dev'), devBefore, "Dev's branch untouched by Maya's pull");

  assert.equal((await call('POST', `/team/${p.id}/branch/pull`, { as: 'out', json: {} })).status, 404);
  assert.equal((await call('POST', `/team/${p.id}/branch/pull`, { as: 'rae', json: {} })).status, 403, 'reviewer-only');
  assert.equal((await call('POST', `/team/${p.id}/branch/pull/resolve`, { as: 'rae', json: { resolutions: {} } })).status, 403);
  assert.equal((await call('POST', `/team/${p.id}/branch/pull`, { as: 'teacher', json: {} })).status, 404);
  await team.removeMember({ projectId: p.id, userId: users.dev.id, actorId: users.teacher.id });
  assert.equal((await call('POST', `/team/${p.id}/branch/pull`, { as: 'dev', json: {} })).status, 403, 'removed');
  assert.equal(await branchSnapshot(p.id, 'dev'), devBefore);

  // The branch page carries the Pull banner data, and no markers.
  const page = await call('GET', `/team/${p.id}/branch`, { as: 'maya' });
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('/js/team-conflicts.js') && page.text.includes('id="conflict-overlay"'));
  assert.ok(!page.text.includes('<<<<<<<'));
});

test('a pull alone can only be proposed onto an open pull request', async () => {
  const p = await newProject();
  await edit(p.id, 'maya', 'style.css', cssLine(3, 'li { color: plum; }'));
  await approve(p.id, (await propose(p.id, 'maya', 'Plum list items for fun')).id);
  // Dev has no changes and no pull request: after a clean pull there's
  // nothing of his own to propose.
  assert.deepEqual(await pull(p.id, 'dev'), { pulled: true });
  assert.deepEqual((await team.branchChanges(await ctxFor(p.id, 'dev'))).changes, []);
  await assert.rejects(propose(p.id, 'dev', 'Nothing really changed here'), /no changes to propose/);
});
