// Tests for the task board (lib/team/tasks.js and its routes), linking a task
// from Propose, and viewing teammates' branches (lib/team/view.js), milestone
// 7. Runs against the local database in .env (never production: it refuses
// a remote host).
//
// Testing rule: this only creates and deletes records it created itself: its
// own users (google_id 'team-test-<tag>-...') and team projects. At the end it
// deletes those team projects (and with them their tasks, branches, commits,
// pull requests and events), the blobs it wrote that are unreferenced and
// newer than the run, its users' pr_reads rows and its users.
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
  throw new Error('team-tasks tests only run against a local database');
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
const STARTER = {
  'index.html': `<h1>Tasks ${TAG}</h1>\n<p>one</p>\n<p>two</p>\n`,
  'style.css': `h1 { color: red; } /* ${TAG} */\n`,
  'script.js': `console.log('${TAG}');\n`,
};

// maya and dev contribute, rae reviews only.
async function newProject() {
  for (const c of Object.values(STARTER)) track(c);
  const p = await team.createProject({ title: `Tasks test ${TAG}`, teacherId: users.teacher.id, starterFiles: STARTER });
  made.projects.push(p.id);
  for (const key of ['maya', 'dev', 'rae']) await team.addMember({ projectId: p.id, userId: users[key].id, actorId: users.teacher.id });
  await team.setRoles({ projectId: p.id, userId: users.rae.id, roles: ['reviewer'], actorId: users.teacher.id });
  return p;
}
const ctxFor = (projectId, key) => team.membership(projectId, users[key].id);
async function edit(projectId, key, filePath, content) {
  await team.saveWorkingFile(await ctxFor(projectId, key), filePath, track(content));
}
const mainOf = async projectId =>
  (await pool.query('SELECT b.* FROM branches b JOIN team_projects p ON p.main_branch_id = b.id WHERE p.id = $1', [projectId])).rows[0];
const prRow = async id => (await pool.query('SELECT * FROM pull_requests WHERE id = $1', [id])).rows[0];
const taskRow = async id => (await pool.query('SELECT * FROM team_tasks WHERE id = $1', [id])).rows[0];
const eventsOf = async (projectId, type) =>
  (await pool.query('SELECT * FROM team_events WHERE project_id = $1 AND type = $2 ORDER BY id', [projectId, type])).rows;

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
async function addTask(projectId, as, title, notes = '') {
  const r = await call('POST', `/team/${projectId}/tasks`, { as, json: { title, notes } });
  assert.equal(r.status, 200, r.text);
  return r.body.id;
}
const act = (projectId, taskId, action, as, json) => call('POST', `/team/${projectId}/tasks/${taskId}/${action}`, { as, json });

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
  app.use(express.urlencoded({ extended: false }));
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

// ── The board ──

test('a member adds a task; everyone sees it under Open; claim and unclaim', async () => {
  const p = await newProject();
  const id = await addTask(p.id, 'maya', `Filter by cuisine ${TAG}`, 'A dropdown above the list');

  for (const who of ['dev', 'rae']) {
    const home = await call('GET', `/team/${p.id}`, { as: who });
    assert.equal(home.status, 200);
    assert.ok(home.text.includes(`Filter by cuisine ${TAG}`));
    assert.ok(home.text.includes('A dropdown above the list'));
  }
  let groups = await team.listTasks(p.id, users.dev);
  assert.equal(groups.todo.length, 1);

  assert.equal((await act(p.id, id, 'claim', 'dev')).status, 200);
  assert.equal((await taskRow(id)).owner_user_id, users.dev.id);
  const mayaHome = await call('GET', `/team/${p.id}`, { as: 'maya' });
  assert.match(mayaHome.text, /Claimed by <strong>Dev Test<\/strong>/);
  // Someone else can't claim it now.
  assert.equal((await act(p.id, id, 'claim', 'maya')).status, 409);

  assert.equal((await act(p.id, id, 'unclaim', 'dev')).status, 200);
  const row = await taskRow(id);
  assert.equal(row.status, 'todo');
  assert.equal(row.owner_user_id, null);
  groups = await team.listTasks(p.id, users.dev);
  assert.equal(groups.todo.length, 1);

  // A student can claim more than one task; a reviewer-only member can claim too.
  const two = await addTask(p.id, 'dev', `Second ${TAG}`);
  assert.equal((await act(p.id, id, 'claim', 'dev')).status, 200);
  assert.equal((await act(p.id, two, 'claim', 'dev')).status, 200);
  const three = await addTask(p.id, 'maya', `Third ${TAG}`);
  assert.equal((await act(p.id, three, 'claim', 'rae')).status, 200);

  // Timeline lines in plain words.
  const timeline = (await team.teamHome(await ctxFor(p.id, 'maya'))).timeline.map(t => t.text);
  assert.ok(timeline.includes(`Maya Test added the task 'Filter by cuisine ${TAG}'`));
  assert.ok(timeline.includes(`Dev Test claimed 'Filter by cuisine ${TAG}'`));
  assert.ok(timeline.includes(`Dev Test unclaimed 'Filter by cuisine ${TAG}'`));
});

test("students can't edit, unclaim or finish another student's task, or delete any task", async () => {
  const p = await newProject();
  const id = await addTask(p.id, 'maya', `Maya's task ${TAG}`);

  // Only its creator edits it, and only while it's open.
  assert.equal((await call('PATCH', `/team/${p.id}/tasks/${id}`, { as: 'dev', json: { title: 'Hijacked' } })).status, 403);
  assert.equal((await call('PATCH', `/team/${p.id}/tasks/${id}`, { as: 'maya', json: { title: `Renamed ${TAG}`, notes: 'n' } })).status, 200);
  assert.equal((await taskRow(id)).title, `Renamed ${TAG}`);

  assert.equal((await act(p.id, id, 'claim', 'maya')).status, 200);
  assert.equal((await call('PATCH', `/team/${p.id}/tasks/${id}`, { as: 'maya', json: { title: 'Too late' } })).status, 403);
  assert.equal((await act(p.id, id, 'unclaim', 'dev')).status, 403);
  assert.equal((await act(p.id, id, 'done', 'dev')).status, 403);
  assert.equal((await act(p.id, id, 'reopen', 'maya')).status, 403);
  assert.equal((await act(p.id, id, 'assign', 'maya', { userId: users.dev.id })).status, 403);
  assert.equal((await call('DELETE', `/team/${p.id}/tasks/${id}`, { as: 'maya' })).status, 403);
  assert.equal((await call('DELETE', `/team/${p.id}/tasks/${id}`, { as: 'dev' })).status, 403);

  // Outsiders and signed-out callers can't reach the board at all.
  assert.equal((await call('POST', `/team/${p.id}/tasks`, { as: 'out', json: { title: 'x' } })).status, 404);
  assert.equal((await act(p.id, id, 'claim', 'out')).status, 404);

  const row = await taskRow(id);
  assert.equal(row.status, 'claimed');
  assert.equal(row.owner_user_id, users.maya.id);

  // The owner can mark it done.
  assert.equal((await act(p.id, id, 'done', 'maya')).status, 200);
  assert.equal((await taskRow(id)).status, 'done');

  // Limits.
  assert.equal((await call('POST', `/team/${p.id}/tasks`, { as: 'dev', json: { title: '   ' } })).status, 400);
  assert.equal((await call('POST', `/team/${p.id}/tasks`, { as: 'dev', json: { title: 'x'.repeat(101) } })).status, 400);
  assert.equal((await call('POST', `/team/${p.id}/tasks`, { as: 'dev', json: { title: 'ok', notes: 'x'.repeat(1001) } })).status, 400);
  assert.equal((await call('POST', `/team/${p.id}/tasks`, { as: 'dev', json: { title: 'x'.repeat(100), notes: 'x'.repeat(1000) } })).status, 200);
});

test('the teacher can edit, assign, unclaim, reopen and delete any task', async () => {
  const p = await newProject();
  const id = await addTask(p.id, 'maya', `Teacher test ${TAG}`);

  // The teacher assigns instead of claiming.
  assert.equal((await act(p.id, id, 'claim', 'teacher')).status, 403);
  assert.equal((await act(p.id, id, 'assign', 'teacher', { userId: users.dev.id })).status, 200);
  assert.equal((await taskRow(id)).owner_user_id, users.dev.id);
  assert.equal((await act(p.id, id, 'assign', 'teacher', { userId: users.out.id })).status, 400, 'not a member');
  // Reassign a claimed task.
  assert.equal((await act(p.id, id, 'assign', 'teacher', { userId: users.maya.id })).status, 200);
  assert.equal((await taskRow(id)).owner_user_id, users.maya.id);

  assert.equal((await call('PATCH', `/team/${p.id}/tasks/${id}`, { as: 'teacher', json: { title: `Edited ${TAG}`, notes: 'by teacher' } })).status, 200);
  assert.equal((await act(p.id, id, 'unclaim', 'teacher')).status, 200);
  assert.equal((await taskRow(id)).status, 'todo');
  assert.equal((await act(p.id, id, 'done', 'teacher')).status, 200);
  assert.equal((await act(p.id, id, 'reopen', 'teacher')).status, 200);
  const row = await taskRow(id);
  assert.equal(row.status, 'todo');
  assert.equal(row.title, `Edited ${TAG}`);
  assert.equal((await call('DELETE', `/team/${p.id}/tasks/${id}`, { as: 'teacher' })).status, 200);
  assert.equal(await taskRow(id), undefined);

  // The teacher's page has the board with the teacher's controls.
  const id2 = await addTask(p.id, 'teacher', `On the teacher page ${TAG}`);
  const page = await call('GET', `/admin/teams/${p.id}`, { as: 'teacher' });
  assert.equal(page.status, 200);
  assert.ok(page.text.includes(`On the teacher page ${TAG}`));
  assert.ok(page.text.includes('data-assign'));
  assert.ok(page.text.includes(`data-task="${id2}"`));

  const timeline = (await team.teamHome(await ctxFor(p.id, 'dev'))).timeline.map(t => t.text);
  assert.ok(timeline.includes(`Teacher gave 'Teacher test ${TAG}' to Dev Test`), timeline.join('\n'));
  assert.ok(timeline.includes(`Teacher deleted the task 'Edited ${TAG}'`));
  assert.ok(timeline.includes(`Teacher reopened the task 'Edited ${TAG}'`));
});

test('a task linked from Propose is done when that pull request merges, and stays claimed if declined', async () => {
  const p = await newProject();
  const linked = await addTask(p.id, 'maya', `Linked ${TAG}`);
  const other = await addTask(p.id, 'dev', `Dev's ${TAG}`);
  await act(p.id, linked, 'claim', 'maya');
  await act(p.id, other, 'claim', 'dev');

  // The Propose dialog lists only the caller's claimed tasks.
  let changes = await call('GET', `/team/${p.id}/branch/changes`, { as: 'maya' });
  assert.deepEqual(changes.body.tasks.map(t => t.id), [linked]);

  // Linking someone else's task is refused, and nothing is proposed.
  await edit(p.id, 'maya', 'style.css', `h1 { color: green; } /* ${TAG} */\n`);
  const bad = await call('POST', `/team/${p.id}/branch/propose`, { as: 'maya', json: { message: 'Green headings now', taskId: other } });
  assert.equal(bad.status, 400);
  assert.equal(await team.latestPullRequest((await ctxFor(p.id, 'maya')).branch.id), null);

  const ok = await call('POST', `/team/${p.id}/branch/propose`, { as: 'maya', json: { message: 'Green headings now', taskId: linked } });
  assert.equal(ok.status, 200, ok.text);
  const prId = ok.body.pr.id;
  assert.equal((await taskRow(linked)).pr_id, prId);

  // Declined: still claimed, link kept, and the dialog preselects it.
  const declined = await call('POST', `/team/${p.id}/pr/${prId}/decline`, { as: 'rae', json: { comment: 'Not this colour' } });
  assert.equal(declined.status, 200);
  let row = await taskRow(linked);
  assert.equal(row.status, 'claimed');
  assert.equal(row.pr_id, prId);
  changes = await call('GET', `/team/${p.id}/branch/changes`, { as: 'maya' });
  assert.equal(changes.body.tasks[0].selected, true);

  // Propose again (a new pull request), link again, merge: done.
  await edit(p.id, 'maya', 'style.css', `h1 { color: teal; } /* ${TAG} */\n`);
  const again = await call('POST', `/team/${p.id}/branch/propose`, { as: 'maya', json: { message: 'Teal headings instead', taskId: linked } });
  assert.equal(again.status, 200);
  const pr2 = await prRow(again.body.pr.id);
  assert.notEqual(pr2.id, prId);
  const merged = await call('POST', `/team/${p.id}/pr/${pr2.id}/approve`, {
    as: 'rae', json: { mainHead: (await mainOf(p.id)).head_commit_id, prHead: pr2.head_commit_id, ranProgram: true },
  });
  assert.equal(merged.status, 200, merged.text);
  row = await taskRow(linked);
  assert.equal(row.status, 'done');
  assert.equal(row.pr_id, pr2.id);
  assert.equal((await taskRow(other)).status, 'claimed', 'unlinked tasks are untouched');

  const done = await eventsOf(p.id, 'task_done');
  assert.equal(done.length, 1);
  assert.equal(done[0].data.auto, true);
  const timeline = (await team.teamHome(await ctxFor(p.id, 'dev'))).timeline.map(t => t.text);
  assert.ok(timeline.includes(`'Linked ${TAG}' is done: Maya Test's change was merged`));

  // The board links the finished task to its pull request.
  const home = await call('GET', `/team/${p.id}`, { as: 'dev' });
  assert.ok(home.text.includes(`finished by pull request #${pr2.id}`));
});

test('removing a member returns their claimed tasks to Open; removed members are read-only', async () => {
  const p = await newProject();
  const a = await addTask(p.id, 'dev', `Dev claims ${TAG}`);
  const b = await addTask(p.id, 'dev', `Dev finishes ${TAG}`);
  await act(p.id, a, 'claim', 'dev');
  await act(p.id, b, 'claim', 'dev');
  await act(p.id, b, 'done', 'dev');

  await team.removeMember({ projectId: p.id, userId: users.dev.id, actorId: users.teacher.id });
  const ra = await taskRow(a);
  assert.equal(ra.status, 'todo');
  assert.equal(ra.owner_user_id, null);
  assert.equal((await taskRow(b)).status, 'done', 'finished work stays done');
  const released = await eventsOf(p.id, 'task_released');
  assert.equal(released.length, 1);
  const timeline = (await team.teamHome(await ctxFor(p.id, 'maya'))).timeline.map(t => t.text);
  assert.ok(timeline.includes(`'Dev claims ${TAG}' is open again: Dev Test left the team`));

  // Dev can still read the board but change nothing.
  assert.equal((await call('GET', `/team/${p.id}`, { as: 'dev' })).status, 200);
  assert.equal((await call('POST', `/team/${p.id}/tasks`, { as: 'dev', json: { title: 'x' } })).status, 403);
  assert.equal((await act(p.id, a, 'claim', 'dev')).status, 403);
});

test('task titles and notes are shown as text', async () => {
  const p = await newProject();
  const evil = '<script>alert(1)</script>';
  await addTask(p.id, 'maya', evil, `<img src=x onerror=alert(2)> ${TAG}`);
  for (const [as, url] of [['dev', `/team/${p.id}`], ['teacher', `/admin/teams/${p.id}`]]) {
    const page = await call('GET', url, { as });
    assert.equal(page.status, 200);
    assert.ok(!page.text.includes(evil), `${url} printed the raw title`);
    assert.ok(page.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(!page.text.includes('<img src=x'));
  }
});

// ── Viewing teammates' branches ──

test("teammates' branches: off by default for contributors; reviewers and the teacher always; on for everyone", async () => {
  const p = await newProject();
  await edit(p.id, 'dev', 'index.html', `<h1>Dev's work ${TAG}</h1>\n<script>parent.document.title='x'</script>\n`);
  const devPage = `/team/${p.id}/members/${users.dev.id}/branch`;

  assert.equal((await call('GET', devPage, { as: 'maya' })).status, 404, 'contributor, setting off');
  const home = await call('GET', `/team/${p.id}`, { as: 'maya' });
  assert.ok(!home.text.includes('View branch'));

  for (const as of ['rae', 'teacher']) {
    const r = await call('GET', devPage, { as });
    assert.equal(r.status, 200, as);
    assert.ok(r.text.includes(`Dev's work ${TAG}`) || r.text.includes('Dev\\u0027s work'), 'files are on the page');
    assert.ok(r.text.includes('sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox"'));
    assert.ok(!r.text.includes('allow-same-origin'));
    assert.ok(r.text.includes('/js/preview-frame.js'));
    // The file contents are inline JSON with every "<" escaped.
    assert.ok(!r.text.includes("<script>parent.document.title='x'</script>"));
  }
  assert.ok((await call('GET', `/team/${p.id}`, { as: 'rae' })).text.includes('View branch'));
  assert.equal((await call('GET', devPage, { as: 'out' })).status, 404);

  // The teacher turns it on: every current member can view.
  const set = await call('POST', `/admin/teams/${p.id}/settings`, { as: 'teacher' });
  assert.equal(set.status, 302);
  // (A form post with the box unticked turns it off; ticked sends teammate_view=on.)
  const on = await fetch(`${base}/admin/teams/${p.id}/settings`, {
    method: 'POST', redirect: 'manual',
    headers: { 'x-test-user': String(users.teacher.id), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'teammate_view=on',
  });
  assert.equal(on.status, 302);
  assert.equal((await pool.query('SELECT settings FROM team_projects WHERE id = $1', [p.id])).rows[0].settings.teammate_view, true);
  assert.equal((await call('GET', devPage, { as: 'maya' })).status, 200);
  assert.ok((await call('GET', `/team/${p.id}`, { as: 'maya' })).text.includes('View branch'));
  assert.equal((await call('POST', `/admin/teams/${p.id}/settings`, { as: 'maya' })).status, 403, 'students can\'t change it');

  // Your own link goes to your own branch; removed members see nothing.
  assert.equal((await call('GET', `/team/${p.id}/members/${users.maya.id}/branch`, { as: 'maya' })).status, 302);
  await team.removeMember({ projectId: p.id, userId: users.maya.id, actorId: users.teacher.id });
  assert.equal((await call('GET', devPage, { as: 'maya' })).status, 404);
  // A removed member's branch: only the teacher.
  assert.equal((await call('GET', `/team/${p.id}/members/${users.maya.id}/branch`, { as: 'dev' })).status, 404);
  assert.equal((await call('GET', `/team/${p.id}/members/${users.maya.id}/branch`, { as: 'teacher' })).status, 200);

  // Off again.
  await call('POST', `/admin/teams/${p.id}/settings`, { as: 'teacher' });
  assert.equal((await call('GET', devPage, { as: 'dev' })).status, 302, 'own branch');
  assert.equal((await pool.query('SELECT settings FROM team_projects WHERE id = $1', [p.id])).rows[0].settings.teammate_view, false);
});

test('the branch view page has no way to change the branch', async () => {
  const p = await newProject();
  const r = await call('GET', `/team/${p.id}/members/${users.dev.id}/branch`, { as: 'teacher' });
  assert.equal(r.status, 200);
  for (const s of ['Propose change', '/branch/files', '/branch/pull', 'contenteditable', '<textarea']) {
    assert.ok(!r.text.includes(s), `page contains ${s}`);
  }
});
