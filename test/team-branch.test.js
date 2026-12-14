// Tests for student branches and Propose change (lib/team/branch.js,
// routes/team.js and the teacher's pull request pages), milestone 4.
// Runs against the local database in .env (never production: it refuses a
// remote host).
//
// Testing rule (brief section 1): this only creates and deletes records it
// created itself: its own users (google_id 'team-test-<tag>-...') and team
// projects. At the end it deletes those team projects (which removes their
// branches, working files, commits, pull requests and events), the blobs it
// wrote that are unreferenced and newer than the run, and its users.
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
  throw new Error('team-branch tests only run against a local database');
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

// Tagged content, so every blob this run writes is new and its own.
const t = s => `${s} /* ${TAG} */\n`;
const track = c => { made.hashes.add(hashContent(team.normalizeContent(c))); return c; };

async function newProject(title = `Branch test ${TAG}`) {
  const starterFiles = {
    'index.html': track(t('<h1>Home</h1>')), 'style.css': track(t('h1 { color: red; }')), 'script.js': track(t('console.log(1);')),
  };
  const p = await team.createProject({ title, teacherId: users.teacher.id, starterFiles });
  made.projects.push(p.id);
  return p;
}
async function addMember(projectId, key) {
  return team.addMember({ projectId, userId: users[key].id, actorId: users.teacher.id });
}
const ctxFor = (projectId, key) => team.membership(projectId, users[key].id);
async function edit(projectId, key, filePath, content) {
  await team.saveWorkingFile(await ctxFor(projectId, key), filePath, track(content));
}
const count = async (sql, params) => Number((await pool.query(sql, params)).rows[0].n);
const branchOf = async (projectId, key) =>
  (await pool.query('SELECT * FROM branches WHERE project_id = $1 AND owner_user_id = $2', [projectId, users[key].id])).rows[0];
const mainOf = async projectId =>
  (await pool.query('SELECT b.* FROM branches b JOIN team_projects p ON p.main_branch_id = b.id WHERE p.id = $1', [projectId])).rows[0];
const activePrs = async branchId =>
  count(`SELECT COUNT(*) AS n FROM pull_requests WHERE branch_id = $1 AND status IN ('open', 'changes_requested')`, [branchId]);

// A small app with the real routes, signed in as whichever test user the
// x-test-user header names.
let server, base;
async function call(method, urlPath, { as, json } = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: { 'x-test-user': as ? String(users[as].id) : '', ...(json ? { 'Content-Type': 'application/json' } : {}) },
    body: json ? JSON.stringify(json) : undefined,
    redirect: 'manual',
  });
  return { status: res.status, text: await res.text() };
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
  if (made.users.length) await pool.query(`DELETE FROM users WHERE id = ANY($1) AND google_id LIKE 'team-test-%'`, [made.users]);
  console.log(`# cleanup: ${made.projects.length} test team projects, ${blobs} test blobs, ${made.users.length} test users`);
  await pool.end();
});

// ── Membership ──

test('membership: never a member is null; removed and reviewer-only members are read-only', async () => {
  const p = await newProject();
  await addMember(p.id, 'maya');
  await addMember(p.id, 'dev');
  await addMember(p.id, 'rae');
  await team.setRoles({ projectId: p.id, userId: users.rae.id, roles: ['reviewer'], actorId: users.teacher.id });
  await team.removeMember({ projectId: p.id, userId: users.dev.id, actorId: users.teacher.id });

  assert.equal(await ctxFor(p.id, 'out'), null);
  assert.equal(await ctxFor(p.id, 'teacher'), null);
  assert.equal((await ctxFor(p.id, 'maya')).readOnlyReason, null);
  assert.equal((await ctxFor(p.id, 'dev')).readOnlyReason, 'removed');
  assert.equal((await ctxFor(p.id, 'rae')).readOnlyReason, 'reviewer');

  // The dashboard link: current members only.
  const listed = async key => (await team.listStudentProjects(users[key].id)).some(x => x.id === p.id);
  assert.equal(await listed('maya'), true);
  assert.equal(await listed('rae'), true);
  assert.equal(await listed('dev'), false);
  assert.equal(await listed('out'), false);
});

// ── Working files ──

test('working files: save, create, rename and delete within the path rules and limits', async () => {
  const p = await newProject();
  await addMember(p.id, 'maya');
  const ctx = await ctxFor(p.id, 'maya');

  await team.saveWorkingFile(ctx, 'index.html', track(t('<h1>Edited</h1>')));
  assert.equal((await team.readWorkingFiles(ctx.branch.id))['index.html'], t('<h1>Edited</h1>'));
  await team.saveWorkingFile(ctx, 'style.css', 'a {}\r\nb {}\r\n');
  assert.equal((await team.readWorkingFiles(ctx.branch.id))['style.css'], 'a {}\nb {}\n', 'line endings normalized');

  await team.createWorkingFile(ctx, 'about.html');
  await assert.rejects(team.createWorkingFile(ctx, 'about.html'), e => e.code === 'conflict');
  for (const bad of ['a/b.html', '../x.html', '', '   ', 'x\u0001.html', 'x'.repeat(101)]) {
    await assert.rejects(team.createWorkingFile(ctx, bad), team.TeamError, `refuses ${JSON.stringify(bad)}`);
  }
  await team.renameWorkingFile(ctx, 'about.html', 'menu.html');
  await assert.rejects(team.renameWorkingFile(ctx, 'menu.html', 'index.html'), e => e.code === 'conflict');
  await assert.rejects(team.renameWorkingFile(ctx, 'menu.html', 'pages/menu.html'), team.TeamError);
  await assert.rejects(team.saveWorkingFile(ctx, 'nope.html', 'x'), e => e.code === 'not_found');
  await assert.rejects(team.saveWorkingFile(ctx, 'menu.html', 'x'.repeat(team.MAX_FILE_CHARS + 1)), /too large/);
  await team.saveWorkingFile(ctx, 'menu.html', 'x'.repeat(team.MAX_FILE_CHARS)); // exactly at the limit is fine
  await team.deleteWorkingFile(ctx, 'menu.html');
  await assert.rejects(team.deleteWorkingFile(ctx, 'menu.html'), e => e.code === 'not_found');
  assert.deepEqual(Object.keys(await team.readWorkingFiles(ctx.branch.id)), ['index.html', 'script.js', 'style.css']);

  // At most MAX_FILES files.
  for (let i = Object.keys(await team.readWorkingFiles(ctx.branch.id)).length; i < team.MAX_FILES; i++) {
    await team.createWorkingFile(ctx, `f${i}.html`);
  }
  await assert.rejects(team.createWorkingFile(ctx, 'one-too-many.html'), /at most 50 files/);
});

test('read-only members can read but not change anything or propose', async () => {
  const p = await newProject();
  await addMember(p.id, 'dev');
  await addMember(p.id, 'rae');
  await edit(p.id, 'dev', 'index.html', t('<h1>Dev was here</h1>'));
  await team.setRoles({ projectId: p.id, userId: users.rae.id, roles: ['reviewer'], actorId: users.teacher.id });
  await team.removeMember({ projectId: p.id, userId: users.dev.id, actorId: users.teacher.id });

  for (const key of ['dev', 'rae']) {
    const ctx = await ctxFor(p.id, key);
    await assert.rejects(team.saveWorkingFile(ctx, 'index.html', 'x'), team.TeamForbidden);
    await assert.rejects(team.createWorkingFile(ctx, 'new.html'), team.TeamForbidden);
    await assert.rejects(team.renameWorkingFile(ctx, 'index.html', 'home.html'), team.TeamForbidden);
    await assert.rejects(team.deleteWorkingFile(ctx, 'index.html'), team.TeamForbidden);
    await assert.rejects(team.propose({ projectId: p.id, userId: users[key].id, message: 'Trying to propose anyway' }), team.TeamForbidden);
  }
  // The removed member's work is still there to read.
  const devCtx = await ctxFor(p.id, 'dev');
  assert.equal((await team.readWorkingFiles(devCtx.branch.id))['index.html'], t('<h1>Dev was here</h1>'));
  assert.equal(await count('SELECT COUNT(*) AS n FROM pull_requests WHERE project_id = $1', [p.id]), 0);
});

test("a student's changes only ever touch their own branch", async () => {
  const p = await newProject();
  await addMember(p.id, 'maya');
  await addMember(p.id, 'dev');
  await edit(p.id, 'maya', 'index.html', t('<h1>Maya</h1>'));
  const devFiles = await team.readWorkingFiles((await branchOf(p.id, 'dev')).id);
  assert.equal(devFiles['index.html'], t('<h1>Home</h1>'));
  await team.propose({ projectId: p.id, userId: users.maya.id, message: 'Maya changes the heading' });
  assert.equal((await branchOf(p.id, 'dev')).head_commit_id, (await mainOf(p.id)).head_commit_id);
});

// ── Changes and Propose ──

test('changes since the head commit include added, changed and deleted files', async () => {
  const p = await newProject();
  await addMember(p.id, 'maya');
  const ctx = await ctxFor(p.id, 'maya');
  assert.deepEqual((await team.branchChanges(ctx)).changes, []);
  await team.saveWorkingFile(ctx, 'index.html', track(t('<h1>Changed</h1>')));
  await team.createWorkingFile(ctx, 'about.html');
  await team.deleteWorkingFile(ctx, 'script.js');
  const { changes } = await team.branchChanges(ctx);
  assert.deepEqual(changes.map(c => [c.path, c.status]), [['about.html', 'added'], ['index.html', 'changed'], ['script.js', 'removed']]);
  const removed = changes.find(c => c.path === 'script.js');
  assert.equal(removed.before, t('console.log(1);'));
  assert.equal(removed.after, '');
});

test('propose: refused with no changes or a short message', async () => {
  const p = await newProject();
  await addMember(p.id, 'maya');
  await assert.rejects(team.propose({ projectId: p.id, userId: users.maya.id, message: 'Nothing changed here' }), /no changes/);
  await edit(p.id, 'maya', 'index.html', t('<h1>New</h1>'));
  await assert.rejects(team.propose({ projectId: p.id, userId: users.maya.id, message: 'too short' }), /at least 10/);
  await assert.rejects(team.propose({ projectId: p.id, userId: users.maya.id, message: '         x' }), /at least 10/);
  assert.equal(await count('SELECT COUNT(*) AS n FROM pull_requests WHERE project_id = $1', [p.id]), 0);
});

test('a first proposal makes one commit and one open pull request, and moves head and pushed', async () => {
  const p = await newProject();
  await addMember(p.id, 'maya');
  const before = await branchOf(p.id, 'maya');
  const mainBefore = await mainOf(p.id);
  const mainFilesBefore = await team.readCommitFiles(mainBefore.head_commit_id);

  await edit(p.id, 'maya', 'index.html', t('<h1>Maya\'s menu</h1>'));
  const { commit, pr } = await team.propose({ projectId: p.id, userId: users.maya.id, message: '  Add a menu heading for the team  ' });

  const after = await branchOf(p.id, 'maya');
  assert.equal(after.head_commit_id, commit.id);
  assert.equal(after.pushed_commit_id, commit.id);
  assert.equal(after.base_commit_id, before.base_commit_id);
  assert.deepEqual(commit.parent_ids, [before.head_commit_id]);
  assert.deepEqual(commit.author_ids, [users.maya.id]);
  assert.equal(commit.message, 'Add a menu heading for the team');
  assert.deepEqual(await team.readCommitFiles(commit.id), await team.readWorkingFiles(after.id));

  assert.equal(pr.status, 'open');
  assert.equal(pr.base_commit_id, before.base_commit_id);
  assert.equal(pr.head_commit_id, commit.id);
  assert.equal(pr.author_id, users.maya.id);
  assert.equal(await activePrs(after.id), 1);
  assert.equal(await count('SELECT COUNT(*) AS n FROM commits WHERE branch_id = $1', [after.id]), 1);

  // Main is untouched.
  const mainAfter = await mainOf(p.id);
  assert.equal(mainAfter.head_commit_id, mainBefore.head_commit_id);
  assert.deepEqual(await team.readCommitFiles(mainAfter.head_commit_id), mainFilesBefore);

  const { rows: [ev] } = await pool.query(`SELECT * FROM team_events WHERE project_id = $1 AND type = 'change_proposed'`, [p.id]);
  assert.equal(ev.pr_id, pr.id);
  assert.equal(ev.commit_id, commit.id);
  assert.deepEqual(ev.data.files, [{ path: 'index.html', status: 'changed' }]);
});

test('proposing again adds a commit to the same pull request, and reopens one with changes requested', async () => {
  const p = await newProject();
  await addMember(p.id, 'maya');
  await edit(p.id, 'maya', 'index.html', t('<h1>One</h1>'));
  const first = await team.propose({ projectId: p.id, userId: users.maya.id, message: 'First version of my change' });
  await assert.rejects(team.propose({ projectId: p.id, userId: users.maya.id, message: 'Nothing new since then' }), /no changes/);

  // Milestone 5 will set this; the test sets it on its own record.
  await pool.query(`UPDATE pull_requests SET status = 'changes_requested' WHERE id = $1`, [first.pr.id]);
  await edit(p.id, 'maya', 'style.css', t('h1 { color: blue; }'));
  const second = await team.propose({ projectId: p.id, userId: users.maya.id, message: 'Fix the colour as asked' });

  assert.equal(second.pr.id, first.pr.id);
  assert.equal(second.pr.status, 'open');
  assert.equal(second.pr.head_commit_id, second.commit.id);
  assert.equal(second.pr.message, 'First version of my change');
  assert.deepEqual(second.commit.parent_ids, [first.commit.id]);
  const branch = await branchOf(p.id, 'maya');
  assert.equal(await activePrs(branch.id), 1);

  const [listed] = await team.listPullRequests(p.id);
  assert.deepEqual(listed.commits.map(c => c.message), ['First version of my change', 'Fix the colour as asked']);
  assert.deepEqual(listed.files, [{ path: 'index.html', status: 'changed' }, { path: 'style.css', status: 'changed' }]);
  const full = await team.getPullRequest(p.id, first.pr.id);
  assert.equal(full.files.find(f => f.path === 'style.css').after, t('h1 { color: blue; }'));
  assert.equal(full.files.find(f => f.path === 'style.css').before, t('h1 { color: red; }'));
  assert.equal(await team.getPullRequest(p.id + 100000, first.pr.id), null);
});

test('two proposals at once still leave exactly one active pull request', async () => {
  const p = await newProject();
  await addMember(p.id, 'maya');
  await edit(p.id, 'maya', 'index.html', t('<h1>Race</h1>'));
  const results = await Promise.allSettled([
    team.propose({ projectId: p.id, userId: users.maya.id, message: 'Proposal from tab one' }),
    team.propose({ projectId: p.id, userId: users.maya.id, message: 'Proposal from tab two' }),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(results.find(r => r.status === 'rejected').reason.message, /no changes/);
  assert.equal(await activePrs((await branchOf(p.id, 'maya')).id), 1);
  assert.equal(await count('SELECT COUNT(*) AS n FROM pull_requests WHERE project_id = $1', [p.id]), 1);
});

test('the timeline reads in plain words', async () => {
  const e = (type, extra = {}) => team.describeEvent({ type, actor_name: 'Maya Test', actor_role: 'student', ...extra });
  assert.equal(e('change_proposed'), 'Maya Test proposed a change');
  assert.equal(e('change_updated'), 'Maya Test updated their proposed change');
  assert.equal(team.describeEvent({ type: 'member_added', actor_name: 'Jim', actor_role: 'teacher', data: { name: 'Dev' } }), 'Teacher added Dev to the team');
  assert.equal(team.describeEvent({ type: 'roles_changed', actor_role: 'teacher', data: { name: 'Dev', to: ['contributor', 'reviewer'] } }), 'Teacher made Dev a contributor and a reviewer');
});

// ── Routes ──

test('routes: a non-member (or a teacher) gets 404 on every team route', async () => {
  const p = await newProject();
  await addMember(p.id, 'maya');
  const routes = [
    ['GET', `/team/${p.id}`], ['GET', `/team/${p.id}/branch`], ['GET', `/team/${p.id}/branch/changes`],
    ['POST', `/team/${p.id}/branch/files`, { path: 'x.html' }],
    ['PATCH', `/team/${p.id}/branch/files/index.html`, { content: 'hacked' }],
    ['DELETE', `/team/${p.id}/branch/files/index.html`],
    ['POST', `/team/${p.id}/branch/propose`, { message: 'Not my team at all' }],
  ];
  for (const key of ['out', 'teacher']) {
    for (const [method, urlPath, json] of routes) {
      assert.equal((await call(method, urlPath, { as: key, json })).status, 404, `${key} ${method} ${urlPath}`);
    }
  }
  assert.equal((await call('GET', `/team/999999999`, { as: 'maya' })).status, 404);
  assert.equal((await call('GET', `/team/abc`, { as: 'maya' })).status, 404);
  // Signed out: sent to sign in.
  assert.equal((await call('GET', `/team/${p.id}`)).status, 302);
  // Nothing changed.
  assert.equal((await team.readWorkingFiles((await branchOf(p.id, 'maya')).id))['index.html'], t('<h1>Home</h1>'));
});

test("routes: edits and proposals go to the caller's own branch only", async () => {
  const p = await newProject();
  await addMember(p.id, 'maya');
  await addMember(p.id, 'dev');
  const r = await call('PATCH', `/team/${p.id}/branch/files/index.html`, { as: 'dev', json: { content: track(t('<h1>Dev</h1>')) } });
  assert.equal(r.status, 200);
  assert.equal((await team.readWorkingFiles((await branchOf(p.id, 'dev')).id))['index.html'], t('<h1>Dev</h1>'));
  assert.equal((await team.readWorkingFiles((await branchOf(p.id, 'maya')).id))['index.html'], t('<h1>Home</h1>'));

  assert.equal((await call('POST', `/team/${p.id}/branch/files`, { as: 'dev', json: { path: 'a/b.html' } })).status, 400);
  assert.equal((await call('POST', `/team/${p.id}/branch/files`, { as: 'dev', json: { path: 'about.html' } })).status, 200);
  assert.equal((await call('POST', `/team/${p.id}/branch/files`, { as: 'dev', json: { path: 'about.html' } })).status, 409);
  assert.equal((await call('PATCH', `/team/${p.id}/branch/files/about.html`, { as: 'dev', json: { path: 'team.html' } })).status, 200);
  assert.equal((await call('DELETE', `/team/${p.id}/branch/files/team.html`, { as: 'dev' })).status, 200);
  assert.equal((await call('DELETE', `/team/${p.id}/branch/files/team.html`, { as: 'dev' })).status, 404);

  const changes = JSON.parse((await call('GET', `/team/${p.id}/branch/changes`, { as: 'dev' })).text).changes;
  assert.deepEqual(changes.map(c => c.path), ['index.html']);
  assert.equal((await call('POST', `/team/${p.id}/branch/propose`, { as: 'dev', json: { message: 'short' } })).status, 400);
  const ok = await call('POST', `/team/${p.id}/branch/propose`, { as: 'dev', json: { message: 'Dev changes the heading' } });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.text).pr.status, 'open');
  assert.equal(await activePrs((await branchOf(p.id, 'maya')).id), 0);
  assert.equal(await activePrs((await branchOf(p.id, 'dev')).id), 1);
});

test('routes: a removed member opens their branch read-only and every write is 403', async () => {
  const p = await newProject();
  await addMember(p.id, 'dev');
  await team.removeMember({ projectId: p.id, userId: users.dev.id, actorId: users.teacher.id });
  const home = await call('GET', `/team/${p.id}`, { as: 'dev' });
  assert.equal(home.status, 200);
  assert.match(home.text, /removed from this team/);
  const ide = await call('GET', `/team/${p.id}/branch`, { as: 'dev' });
  assert.equal(ide.status, 200);
  assert.match(ide.text, /const READONLY\s+= true;/);
  for (const [method, urlPath, json] of [
    ['PATCH', `/team/${p.id}/branch/files/index.html`, { content: 'x' }],
    ['POST', `/team/${p.id}/branch/files`, { path: 'x.html' }],
    ['DELETE', `/team/${p.id}/branch/files/index.html`],
    ['POST', `/team/${p.id}/branch/propose`, { message: 'Proposing after removal' }],
  ]) {
    assert.equal((await call(method, urlPath, { as: 'dev', json })).status, 403, `${method} ${urlPath}`);
  }
});

test('pages: the team IDE leaves out personal-project tools, and everything is escaped and sandboxed', async () => {
  const evil = '<script>alert(1)</script>';
  const p = await newProject(evil);
  await addMember(p.id, 'maya');
  await edit(p.id, 'maya', 'index.html', t(`<p>${evil}</p><script>fetch('/admin/teams')</script>`));
  await team.propose({ projectId: p.id, userId: users.maya.id, message: `Adds ${evil} to the page` });

  const ide = (await call('GET', `/team/${p.id}/branch`, { as: 'maya' })).text;
  assert.ok(!ide.includes(evil), 'no raw script from the title or files in the IDE');
  assert.ok(ide.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'title shown as text');
  for (const absent of ['card-toggle-btn', 'menu-data-btn', 'id="site-bar"', 'id="menu-modal-overlay"', 'id="card-drawer" class="card-drawer open"']) {
    assert.ok(!ide.includes(absent), `team IDE has no ${absent}`);
  }
  assert.ok(ide.includes('id="team-banner"') && ide.includes('/js/team-branch.js'));
  assert.ok(ide.includes('<script src="/js/preview-doc.js"></script>'));

  const home = (await call('GET', `/team/${p.id}`, { as: 'maya' })).text;
  assert.ok(!home.includes(evil), 'no raw script on the team home');
  assert.ok(home.includes('Maya Test proposed a change'));
  assert.match(home, /<iframe id="main-preview"[^>]*sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox"/);
  assert.ok(!/allow-same-origin/.test(home + ide), 'no preview gets the app origin');

  // Teacher pages.
  const page = await call('GET', `/admin/teams/${p.id}`, { as: 'teacher' });
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes(evil));
  assert.match(page.text, /Pull requests/);
  const { rows: [pr] } = await pool.query('SELECT id FROM pull_requests WHERE project_id = $1', [p.id]);
  // Milestone 5: the old teacher page sends the teacher to the shared review page.
  const old = await call('GET', `/admin/teams/${p.id}/pulls/${pr.id}`, { as: 'teacher' });
  assert.equal(old.status, 302);
  const prPage = await call('GET', `/team/${p.id}/pr/${pr.id}`, { as: 'teacher' });
  assert.equal(prPage.status, 200);
  assert.ok(!prPage.text.includes(evil));
  assert.ok(!prPage.text.includes('</script><script>'), 'file contents cannot close the script tag');
  assert.equal((await call('GET', `/admin/teams/${p.id}/pulls/${pr.id}`, { as: 'maya' })).status, 403);
  assert.equal((await call('GET', `/team/${p.id}/pr/999999999`, { as: 'teacher' })).status, 404);
});
