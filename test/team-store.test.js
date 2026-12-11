// Database tests for lib/team/store.js and lib/team/setup.js. Runs against
// the local database in .env (never production: it refuses a remote host).
//
// Testing rule (brief section 1): this only creates and deletes records it
// created itself. It makes its own users (google_id 'team-test-<tag>-...')
// and team projects, and at the end deletes those team projects (which
// removes their branches, commits and events), the blobs it wrote that are
// unreferenced and newer than the run, and its users. Nothing that existed
// before the run is modified or deleted.
require('dotenv').config();
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const pool = require('../db');
const team = require('../lib/team');
const { hashContent } = require('../lib/publishedSites');

const url = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url)) {
  throw new Error('team-store tests only run against a local database');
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
  users[key] = u.id;
}

// Tagged content, so every blob this run writes is new and its own.
const t = s => `${s} /* ${TAG} */`;
function track(files) { for (const c of Object.values(files)) made.hashes.add(hashContent(team.normalizeContent(c))); return files; }
async function newProject(extra = {}) {
  const starterFiles = track(extra.starterFiles || {
    'index.html': t('<h1>Home</h1>\n'), 'style.css': t('h1 { color: red; }\n'), 'script.js': t('console.log(1);\n'),
  });
  const p = await team.createProject({ title: `Test team ${TAG}`, teacherId: users.teacher, ...extra, starterFiles });
  made.projects.push(p.id);
  return p;
}
const count = async (sql, params) => Number((await pool.query(sql, params)).rows[0].n);

test.before(async () => {
  await makeUser('teacher', 'Test Teacher', 'teacher');
  await makeUser('alex1', 'Alex Smith', 'student');
  await makeUser('alex2', 'Alex Stone', 'student');
  await makeUser('ana', 'Ana María de la Cruz', 'student');
});

test.after(async () => {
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

// ── Commits ──

test('createCommit and readCommitFiles round-trip exactly', async () => {
  const p = await newProject();
  const files = track({
    'index.html': t('<!DOCTYPE html>\n<p>café — \u{1F355} "quotes" & <tags>\n'),
    'empty.js': '',
    'no-newline.css': t('p { margin: 0 }'),
    'tabs.js': t('\tindented\n\n\ntrailing   \n'),
  });
  const c = await team.createCommit({ projectId: p.id, branchId: p.main_branch_id, files, message: 'round trip', authorIds: [users.teacher], parentIds: [] });
  assert.deepEqual(await team.readCommitFiles(c.id), files);
  assert.deepEqual(c.parent_ids, []);
  assert.deepEqual(c.author_ids, [users.teacher]);
});

test('the same content is stored once in blobs', async () => {
  const p = await newProject();
  const shared = t('shared content\n');
  track({ x: shared });
  const hash = hashContent(shared);
  const c1 = await team.createCommit({ projectId: p.id, branchId: p.main_branch_id, files: { 'a.js': shared, 'b.js': shared } });
  const c2 = await team.createCommit({ projectId: p.id, branchId: p.main_branch_id, files: { 'c.js': shared }, parentIds: [c1.id] });
  assert.equal(await count('SELECT COUNT(*) n FROM blobs WHERE hash = $1', [hash]), 1);
  assert.equal(await count('SELECT COUNT(*) n FROM commit_files WHERE blob_hash = $1 AND commit_id = ANY($2)', [hash, [c1.id, c2.id]]), 3);
  assert.deepEqual(c2.parent_ids, [c1.id]);
});

test('line endings are normalized before hashing and storing', async () => {
  const p = await newProject();
  const unix = t('one\ntwo\n');
  track({ x: unix });
  const c = await team.createCommit({ projectId: p.id, branchId: p.main_branch_id, files: { 'w.txt': unix.replace(/\n/g, '\r\n'), 'u.txt': unix } });
  const back = await team.readCommitFiles(c.id);
  assert.equal(back['w.txt'], unix);
  const { rows } = await pool.query('SELECT DISTINCT blob_hash FROM commit_files WHERE commit_id = $1', [c.id]);
  assert.equal(rows.length, 1, 'Windows and Unix copies share one blob');
});

test('bad paths are refused and nothing is written', async () => {
  const p = await newProject();
  const before = await count('SELECT COUNT(*) n FROM commits WHERE project_id = $1', [p.id]);
  for (const bad of ['/abs.html', 'dir/a.html', '../x', 'a..b', '', 'back\\slash']) {
    await assert.rejects(team.createCommit({ projectId: p.id, branchId: p.main_branch_id, files: { [bad]: 'x' } }));
  }
  assert.equal(await count('SELECT COUNT(*) n FROM commits WHERE project_id = $1', [p.id]), before);
});

// ── Teacher setup ──

test('creating a project makes main with an initial commit of the starter files', async () => {
  const starter = { 'index.html': t('<p>start</p>\n'), 'style.css': t(''), 'script.js': t('') };
  const p = await newProject({ starterFiles: starter });
  const { rows: [proj] } = await pool.query('SELECT * FROM team_projects WHERE id = $1', [p.id]);
  const { rows: [main] } = await pool.query('SELECT * FROM branches WHERE id = $1', [proj.main_branch_id]);
  assert.equal(main.name, 'main');
  assert.equal(main.owner_user_id, null);
  assert.equal(main.project_id, p.id);
  assert.ok(main.head_commit_id);
  assert.equal(main.pushed_commit_id, main.head_commit_id);
  assert.equal(main.base_commit_id, main.head_commit_id);
  assert.deepEqual(await team.readCommitFiles(main.head_commit_id), starter);
  assert.equal(await count('SELECT COUNT(*) n FROM working_files WHERE branch_id = $1', [main.id]), 0, 'main has no working files');
  assert.equal(await count(`SELECT COUNT(*) n FROM team_events WHERE project_id = $1 AND type = 'project_created'`, [p.id]), 1);
});

test('creating a project validates its input', async () => {
  await assert.rejects(team.createProject({ title: '  ', teacherId: users.teacher }), /title/);
  await assert.rejects(team.createProject({ title: 'x', kind: 'python', teacherId: users.teacher }), /HTML/);
  await assert.rejects(team.createProject({ title: 'x', starterFiles: {}, teacherId: users.teacher }), /starter file/);
  await assert.rejects(team.createProject({ title: 'x', listingDirectoryId: -1, teacherId: users.teacher }), /directory/);
});

test('a linked listing directory is saved; a practice one is refused', async () => {
  const { rows: real } = await pool.query('SELECT id FROM listing_directories WHERE NOT is_practice LIMIT 1');
  const { rows: practice } = await pool.query('SELECT id FROM listing_directories WHERE is_practice LIMIT 1');
  if (practice.length) {
    await assert.rejects(newProject({ listingDirectoryId: practice[0].id }), /directory/);
  }
  if (!real.length) return test.skip?.('no non-practice directory locally');
  const p = await newProject({ listingDirectoryId: real[0].id });
  assert.equal((await pool.query('SELECT listing_directory_id FROM team_projects WHERE id = $1', [p.id])).rows[0].listing_directory_id, real[0].id);
});

test('adding a student creates their branch with working files identical to main', async () => {
  const p = await newProject();
  const { branch } = await team.addMember({ projectId: p.id, userId: users.alex1, actorId: users.teacher });
  const { rows: [main] } = await pool.query('SELECT * FROM branches WHERE id = $1', [p.main_branch_id]);
  assert.equal(branch.name, 'alex-s');
  assert.equal(branch.owner_user_id, users.alex1);
  assert.equal(branch.head_commit_id, main.head_commit_id);
  assert.equal(branch.pushed_commit_id, main.head_commit_id);
  assert.equal(branch.base_commit_id, main.head_commit_id);
  assert.equal(branch.read_only, false);
  const got = await team.getBranch(p.id, branch.id);
  assert.deepEqual(got.files, await team.readCommitFiles(main.head_commit_id));
  const { rows: [m] } = await pool.query('SELECT * FROM team_project_members WHERE project_id = $1 AND user_id = $2', [p.id, users.alex1]);
  assert.deepEqual(m.roles, ['contributor']);
  assert.equal(m.removed_at, null);
  await assert.rejects(team.addMember({ projectId: p.id, userId: users.alex1, actorId: users.teacher }), /already/);
  await assert.rejects(team.addMember({ projectId: p.id, userId: users.teacher, actorId: users.teacher }), /Only students/);
});

test('branch names: first name and last initial, numbered when taken', async () => {
  const p = await newProject();
  const a = await team.addMember({ projectId: p.id, userId: users.alex1, actorId: users.teacher });
  const b = await team.addMember({ projectId: p.id, userId: users.alex2, actorId: users.teacher });
  const c = await team.addMember({ projectId: p.id, userId: users.ana, actorId: users.teacher });
  assert.deepEqual([a.branch.name, b.branch.name, c.branch.name], ['alex-s', 'alex-s-2', 'ana-c']);
  assert.equal(team.baseBranchName('Cher'), 'cher');
  assert.equal(team.baseBranchName('<script>'), 'script');
  assert.equal(team.baseBranchName('!!!'), 'student');
  assert.equal(team.uniqueBranchName('main', []), 'main-2');
});

test('roles can be changed; a member can be both contributor and reviewer', async () => {
  const p = await newProject();
  await team.addMember({ projectId: p.id, userId: users.alex1, actorId: users.teacher });
  const roles = async () => (await pool.query('SELECT roles FROM team_project_members WHERE project_id = $1 AND user_id = $2', [p.id, users.alex1])).rows[0].roles;
  await team.setRoles({ projectId: p.id, userId: users.alex1, roles: ['reviewer', 'contributor'], actorId: users.teacher });
  assert.deepEqual(await roles(), ['contributor', 'reviewer']);
  await team.setRoles({ projectId: p.id, userId: users.alex1, roles: ['reviewer'], actorId: users.teacher });
  assert.deepEqual(await roles(), ['reviewer']);
  await assert.rejects(team.setRoles({ projectId: p.id, userId: users.alex1, roles: [], actorId: users.teacher }), /at least one role/);
  await assert.rejects(team.setRoles({ projectId: p.id, userId: users.alex1, roles: ['admin'], actorId: users.teacher }), /at least one role/);
  assert.equal(await count(`SELECT COUNT(*) n FROM team_events WHERE project_id = $1 AND type = 'roles_changed'`, [p.id]), 2);
});

test('removing a member makes their branch read-only and keeps its files; re-adding restores it', async () => {
  const p = await newProject();
  const { branch } = await team.addMember({ projectId: p.id, userId: users.alex1, actorId: users.teacher });
  // Simulate work on the branch (milestone 4 will do this through the IDE).
  await pool.query(`UPDATE working_files SET content = $1 WHERE branch_id = $2 AND path = 'index.html'`, [t('<h1>my work</h1>\n'), branch.id]);
  await team.setRoles({ projectId: p.id, userId: users.alex1, roles: ['contributor', 'reviewer'], actorId: users.teacher });
  const before = (await team.getBranch(p.id, branch.id)).files;

  await team.removeMember({ projectId: p.id, userId: users.alex1, actorId: users.teacher });
  let b = (await team.getBranch(p.id, branch.id));
  assert.equal(b.branch.read_only, true);
  assert.deepEqual(b.files, before);
  assert.ok((await pool.query('SELECT removed_at FROM team_project_members WHERE project_id = $1 AND user_id = $2', [p.id, users.alex1])).rows[0].removed_at);
  await assert.rejects(team.removeMember({ projectId: p.id, userId: users.alex1, actorId: users.teacher }), /isn't on this team/);

  const again = await team.addMember({ projectId: p.id, userId: users.alex1, actorId: users.teacher });
  assert.equal(again.readded, true);
  b = await team.getBranch(p.id, branch.id);
  assert.equal(b.branch.read_only, false);
  assert.deepEqual(b.files, before);
  const { rows: [m] } = await pool.query('SELECT * FROM team_project_members WHERE project_id = $1 AND user_id = $2', [p.id, users.alex1]);
  assert.equal(m.removed_at, null);
  assert.deepEqual(m.roles, ['contributor', 'reviewer'], 'roles survive removal');
  assert.equal(await count('SELECT COUNT(*) n FROM branches WHERE project_id = $1 AND owner_user_id = $2', [p.id, users.alex1]), 1, 'no second branch');

  const { events } = await team.getProject(p.id);
  assert.deepEqual(events.map(e => e.type), ['member_readded', 'member_removed', 'roles_changed', 'member_added', 'project_created']);
});

test('getProject lists members, roles, branches, main files and the timeline', async () => {
  const p = await newProject();
  await team.addMember({ projectId: p.id, userId: users.alex1, actorId: users.teacher });
  await team.addMember({ projectId: p.id, userId: users.ana, actorId: users.teacher });
  await team.removeMember({ projectId: p.id, userId: users.ana, actorId: users.teacher });
  const got = await team.getProject(p.id);
  assert.deepEqual(got.members.map(m => [m.name, m.branch_name, !!m.removed_at]), [['Alex Smith', 'alex-s', false], ['Ana María de la Cruz', 'ana-c', true]]);
  assert.deepEqual(got.branches.map(b => b.name), ['main', 'alex-s', 'ana-c']);
  assert.deepEqual(Object.keys(got.mainFiles), ['index.html', 'script.js', 'style.css']);
  assert.equal(got.events[0].type, 'member_removed');
  assert.equal(await team.getProject(-1), null);
});
