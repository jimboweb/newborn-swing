// Tests for ladder branches as data (lib/ladderBranches.js, the branch and
// card routes in routes/admin.js, and the student ladder in routes/cards.js).
// See briefs/newborn-swing-brief-ladder-branches.md. Runs against the local
// database in .env (never production: it refuses a remote host).
//
// Testing rule: this only creates and deletes records it created itself: its
// own users (google_id 'ladder-test-<tag>-...'), branches with two-letter
// codes nobody uses (never R), the checkpoints it adds to them, and the
// prerequisite rows on those checkpoints. Every other checkpoint, card,
// prerequisite and progress row is fingerprinted before and after, and the
// last test checks they are unchanged.
require('dotenv').config();
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const pool = require('../db');

const url = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url)) {
  throw new Error('ladder-branches tests only run against a local database');
}

const TAG = crypto.randomBytes(4).toString('hex');
const made = { users: [], branches: [], checkpoints: [] };
const users = {};
let fingerprintBefore;

async function makeUser(key, name, role) {
  const { rows: [u] } = await pool.query(
    `INSERT INTO users (google_id, email, name, role) VALUES ($1, $2, $3, $4) RETURNING id`,
    [`ladder-test-${TAG}-${key}`, `ladder-test-${TAG}-${key}@example.invalid`, name, role]
  );
  made.users.push(u.id);
  users[key] = { id: u.id, name, role };
}

// Two-letter codes that no branch and no card uses yet, never starting with
// R, T or C, so the teacher's own R branch can't collide with a test run.
async function freeCodes(n) {
  const { rows: b } = await pool.query('SELECT code FROM ladder_branches');
  const { rows: c } = await pool.query('SELECT code FROM checkpoints');
  const used = new Set(b.map(r => r.code.toUpperCase()));
  const prefixes = c.map(r => r.code.toUpperCase());
  const letters = 'ZYXWVQKJ'.split('');
  const out = [];
  for (const a of letters) for (const z of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    const code = a + z;
    if (out.length < n && !used.has(code) && !prefixes.some(p => p.startsWith(code))) out.push(code);
  }
  return out;
}

// Everything the test must not change: every checkpoint, card, prerequisite
// and progress row that isn't on a checkpoint this test made.
async function fingerprint() {
  const ids = made.checkpoints;
  const parts = [];
  for (const [sql, param] of [
    ['SELECT * FROM checkpoints WHERE NOT (id = ANY($1::int[])) ORDER BY id', ids],
    ['SELECT * FROM cards WHERE NOT (checkpoint_id = ANY($1::int[])) ORDER BY checkpoint_id', ids],
    ['SELECT * FROM checkpoint_prereqs WHERE NOT (checkpoint_id = ANY($1::int[])) ORDER BY checkpoint_id, requires_checkpoint_id', ids],
    ['SELECT * FROM progress WHERE NOT (checkpoint_id = ANY($1::int[])) ORDER BY checkpoint_id, student_id', ids],
    ['SELECT * FROM ladder_branches WHERE NOT (key = ANY($1::text[])) ORDER BY key', made.branches],
  ]) {
    parts.push((await pool.query(sql, [param])).rows);
  }
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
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
  try { body = JSON.parse(text); } catch { /* HTML */ }
  return { status: res.status, text, body };
}

async function createBranch(code, name, description = '') {
  const r = await call('POST', '/admin/ladder/branches', { as: 'teacher', json: { code, name, description } });
  if (r.status === 200) made.branches.push(r.body.branch.key);
  return r;
}
async function addCard(branch, title, depth = 1) {
  const r = await call('POST', '/admin/ladder/new', { as: 'teacher', json: { branch, title, depth } });
  if (r.status === 200) {
    made.checkpoints.push(r.body.checkpoint.id);
    // New cards start as drafts; these tests are about what students see.
    const p = await call('POST', `/admin/ladder/${r.body.checkpoint.id}/publish`, { as: 'teacher', json: { published: true } });
    assert.equal(p.status, 200);
    r.body.checkpoint.published = true;
  }
  return r;
}
const branchRow = async key => (await pool.query('SELECT * FROM ladder_branches WHERE key = $1', [key])).rows[0];

test.before(async () => {
  await makeUser('teacher', 'Ladder Test Teacher', 'teacher');
  await makeUser('student', 'Ladder Test Student', 'student');
  // Nothing of this run exists yet, so this covers every existing row.
  fingerprintBefore = await fingerprint();

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use((req, res, next) => {
    const u = Object.values(users).find(x => String(x.id) === req.get('x-test-user'));
    req.user = u || null;
    req.isAuthenticated = () => !!u;
    res.locals.user = req.user;
    next();
  });
  app.use('/cards', require('../routes/cards'));
  app.use('/admin', require('../routes/admin'));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) server.close();
  // Deleting a checkpoint cascades to its card, its prerequisite rows (both
  // directions) and its progress; all of those are this test's own.
  if (made.checkpoints.length) await pool.query('DELETE FROM checkpoints WHERE id = ANY($1)', [made.checkpoints]);
  if (made.branches.length) await pool.query('DELETE FROM ladder_branches WHERE key = ANY($1)', [made.branches]);
  if (made.users.length) await pool.query(`DELETE FROM users WHERE id = ANY($1) AND google_id LIKE 'ladder-test-%'`, [made.users]);
  console.log(`# cleanup: ${made.checkpoints.length} test checkpoints, ${made.branches.length} test branches, ${made.users.length} test users`);
  await pool.end();
});

test('the migration seeded the four existing branches with their codes, order and card ranges', async () => {
  const { rows } = await pool.query(
    `SELECT key, code, name, position, ordinal_base FROM ladder_branches WHERE key IN ('trunk','visual','interactive','data') ORDER BY position`);
  assert.deepEqual(rows.map(r => [r.key, r.code, r.position, r.ordinal_base]), [
    ['trunk', 'T', 0, 0], ['visual', 'V', 1, 1000], ['interactive', 'I', 2, 2000], ['data', 'D', 3, 3000],
  ]);
});

test('only the teacher can manage branches', async () => {
  const r = await call('POST', '/admin/ladder/branches', { as: 'student', json: { code: 'ZZ', name: 'x' } });
  assert.equal(r.status, 403);
  const anon = await call('POST', '/admin/ladder/branches', { json: { code: 'ZZ', name: 'x' } });
  assert.equal(anon.status, 403);
});

test('a new branch needs a valid, unused code and a name', async () => {
  const bad = [
    [{ code: 'T', name: 'x' }, 400], [{ code: 'C', name: 'x' }, 400], [{ code: 'rr', name: 'x' }, 400],
    [{ code: 'ABC', name: 'x' }, 400], [{ code: 'R1', name: 'x' }, 400], [{ code: '', name: 'x' }, 400],
    [{ code: 'V', name: 'x' }, 409], [{ code: 'ZQ', name: '   ' }, 400], [{ code: 'ZQ', name: 'x'.repeat(41) }, 400],
  ];
  for (const [json, status] of bad) {
    const r = await call('POST', '/admin/ladder/branches', { as: 'teacher', json });
    assert.equal(r.status, status, JSON.stringify(json));
    assert.ok(r.body.error);
  }
});

test('creating a branch puts it last, with a card range after every existing card', async () => {
  const [code] = await freeCodes(1);
  const { rows: [{ maxpos }] } = await pool.query('SELECT MAX(position) AS maxpos FROM ladder_branches');
  const { rows: [{ maxord }] } = await pool.query('SELECT MAX(ordinal) AS maxord FROM checkpoints');
  const r = await createBranch(code, `Test Row ${TAG}`, 'Menus, orders and a <b>bill</b>');
  assert.equal(r.status, 200);
  const b = r.body.branch;
  assert.equal(b.code, code);
  assert.equal(b.position, maxpos + 1);
  assert.ok(b.ordinal_base > maxord, 'new range starts past every existing card');
  assert.equal(b.ordinal_base % 1000, 0);
  assert.match(b.key, /^test-row-/);

  // The same code again is refused.
  assert.equal((await call('POST', '/admin/ladder/branches', { as: 'teacher', json: { code, name: 'dup' } })).status, 409);
});

test('cards in a new branch: codes, order, cross-branch prerequisites, and the student ladder', async () => {
  const [code] = await freeCodes(1);
  const { body: { branch: b } } = await createBranch(code, `Ladder Row ${TAG}`, `About menus ${TAG}`);

  const c1 = (await addCard(b.key, `First ${TAG}`)).body.checkpoint;
  const c2 = (await addCard(b.key, `Second ${TAG}`, 2)).body.checkpoint;
  assert.equal(c1.code, `${code}1`);
  assert.equal(c2.code, `${code}2`);
  assert.equal(c1.branch, b.key);
  assert.equal(c1.ordinal, b.ordinal_base + 1);
  assert.equal(c2.ordinal, b.ordinal_base + 2);

  // R2 needs R1 and I1 (an existing card, only referred to, never changed).
  const { rows: [i1] } = await pool.query(`SELECT id, code FROM checkpoints WHERE branch = 'interactive' ORDER BY ordinal LIMIT 1`);
  for (const need of [c1.id, i1.id]) {
    const r = await call('POST', `/admin/ladder/${c2.id}/prereqs`, { as: 'teacher', json: { prereq_id: need } });
    assert.equal(r.status, 200);
  }

  // Reordering inside the branch numbers from its own range.
  assert.equal((await call('POST', '/admin/ladder/reorder', { as: 'teacher', json: { branch: b.key, ids: [c2.id, c1.id] } })).status, 200);
  const { rows: ords } = await pool.query('SELECT id, ordinal FROM checkpoints WHERE id = ANY($1) ORDER BY ordinal', [[c1.id, c2.id]]);
  assert.deepEqual(ords.map(r => [r.id, r.ordinal]), [[c2.id, b.ordinal_base + 1], [c1.id, b.ordinal_base + 2]]);
  await call('POST', '/admin/ladder/reorder', { as: 'teacher', json: { branch: b.key, ids: [c1.id, c2.id] } });
  assert.equal((await call('POST', '/admin/ladder/reorder', { as: 'teacher', json: { branch: 'no-such-branch', ids: [] } })).status, 400);

  // The student ladder shows the branch after Data, with its description,
  // and carries the cross-branch prerequisites the drawer checks.
  const page = await call('GET', '/cards', { as: 'student' });
  assert.equal(page.status, 200);
  const data = page.text.indexOf('data-branch="data"');
  const mine = page.text.indexOf(`data-branch="${b.key}"`);
  assert.ok(data > 0 && mine > data, 'new branch column comes after Data');
  assert.ok(page.text.includes(`About menus ${TAG}`));
  assert.ok(page.text.includes(`data-code="${code}1"`));
  const m = page.text.match(/const allCheckpoints = (\[.*?\]);/);
  const needs = JSON.parse(m[1]).find(c => c.code === `${code}2`).needs.sort();
  assert.deepEqual(needs, [`${code}1`, i1.code].sort());
  assert.ok(page.text.includes('repeat(auto-fill, minmax(320px, 1fr))'));

  // The editor shows it too, with its own section and in every branch menu.
  const editor = await call('GET', '/admin/ladder', { as: 'teacher' });
  assert.equal(editor.status, 200);
  assert.ok(editor.text.includes(`id="list-${b.key}"`));
  assert.ok(editor.text.includes(`<option value="${b.key}"`));
});

test('a branch with cards can be renamed but not recoded or deleted', async () => {
  const [code, other] = await freeCodes(2);
  const { body: { branch: b } } = await createBranch(code, `Has Cards ${TAG}`);
  await addCard(b.key, `Only card ${TAG}`);

  const renamed = await call('PATCH', `/admin/ladder/branches/${b.key}`, { as: 'teacher', json: { name: `Renamed ${TAG}`, description: 'New words' } });
  assert.equal(renamed.status, 200);
  const row = await branchRow(b.key);
  assert.equal(row.name, `Renamed ${TAG}`);
  assert.equal(row.description, 'New words');
  assert.equal(row.key, b.key, 'the key never changes');

  // Sending the same code is fine; a different one is refused.
  assert.equal((await call('PATCH', `/admin/ladder/branches/${b.key}`, { as: 'teacher', json: { code } })).status, 200);
  const recode = await call('PATCH', `/admin/ladder/branches/${b.key}`, { as: 'teacher', json: { code: other } });
  assert.equal(recode.status, 409);
  assert.equal((await branchRow(b.key)).code, code);

  const del = await call('DELETE', `/admin/ladder/branches/${b.key}`, { as: 'teacher' });
  assert.equal(del.status, 409);
  assert.ok(await branchRow(b.key));
});

test('an empty branch can be recoded and deleted', async () => {
  const [code, next] = await freeCodes(2);
  const { body: { branch: b } } = await createBranch(code, `Empty ${TAG}`);
  assert.equal((await call('PATCH', `/admin/ladder/branches/${b.key}`, { as: 'teacher', json: { code: next } })).status, 200);
  assert.equal((await branchRow(b.key)).code, next);
  assert.equal((await call('PATCH', `/admin/ladder/branches/${b.key}`, { as: 'teacher', json: { code: 'V' } })).status, 409);
  assert.equal((await call('DELETE', `/admin/ladder/branches/${b.key}`, { as: 'teacher' })).status, 200);
  assert.equal(await branchRow(b.key), undefined);
  assert.equal((await call('DELETE', `/admin/ladder/branches/${b.key}`, { as: 'teacher' })).status, 404);
});

test('the trunk is fixed', async () => {
  for (const [method, p, json] of [
    ['PATCH', '/admin/ladder/branches/trunk', { name: 'Stem' }],
    ['POST', '/admin/ladder/branches/trunk/move', { direction: 'down' }],
    ['DELETE', '/admin/ladder/branches/trunk'],
  ]) {
    assert.equal((await call(method, p, { as: 'teacher', json })).status, 400, `${method} ${p}`);
  }
  assert.equal((await branchRow('trunk')).name, 'Trunk');
});

test('moving branches changes the order for students and in the editor', async () => {
  const [c1, c2] = await freeCodes(2);
  const { body: { branch: a } } = await createBranch(c1, `Alpha ${TAG}`);
  const { body: { branch: z } } = await createBranch(c2, `Zulu ${TAG}`);
  await addCard(a.key, `A card ${TAG}`);
  await addCard(z.key, `Z card ${TAG}`);

  const pos = async (as, url, key) => (await call('GET', url, { as })).text.indexOf(as === 'student' ? `data-branch="${key}"` : `id="list-${key}"`);
  const before = [await pos('student', '/cards', a.key), await pos('student', '/cards', z.key)];
  assert.ok(before[0] < before[1]);

  assert.equal((await call('POST', `/admin/ladder/branches/${z.key}/move`, { as: 'teacher', json: { direction: 'up' } })).status, 200);
  assert.ok((await pos('student', '/cards', z.key)) < (await pos('student', '/cards', a.key)), 'students see Zulu first');
  assert.ok((await pos('teacher', '/admin/ladder', z.key)) < (await pos('teacher', '/admin/ladder', a.key)), 'editor shows Zulu first');

  // Positions stay a clean 1..n among the non-trunk branches.
  const { rows } = await pool.query(`SELECT position FROM ladder_branches WHERE key <> 'trunk' ORDER BY position`);
  assert.deepEqual(rows.map(r => r.position), rows.map((_, i) => i + 1));

  // The first branch can't go further up; nonsense directions are refused.
  const { rows: [first] } = await pool.query(`SELECT key FROM ladder_branches WHERE key <> 'trunk' ORDER BY position LIMIT 1`);
  const top = await call('POST', `/admin/ladder/branches/${first.key}/move`, { as: 'teacher', json: { direction: 'up' } });
  assert.equal(top.status, 200);
  assert.equal(top.body.moved, false);
  assert.equal((await call('POST', `/admin/ladder/branches/${a.key}/move`, { as: 'teacher', json: { direction: 'sideways' } })).status, 400);

  // Put them back so the next run sees the same order.
  await call('POST', `/admin/ladder/branches/${z.key}/move`, { as: 'teacher', json: { direction: 'down' } });
});

test('card codes may start with two letters; cards only move into branches that exist', async () => {
  const [code] = await freeCodes(1);
  const { body: { branch: b } } = await createBranch(code, `Codes ${TAG}`);
  const c = (await addCard(b.key, `Code card ${TAG}`)).body.checkpoint;

  assert.equal((await call('PATCH', `/admin/ladder/${c.id}`, { as: 'teacher', json: { code: `${code}9a` } })).status, 200);
  assert.equal((await call('PATCH', `/admin/ladder/${c.id}`, { as: 'teacher', json: { code: `${code}Q9` } })).status, 400);
  assert.equal((await call('PATCH', `/admin/ladder/${c.id}`, { as: 'teacher', json: { branch: 'no-such-branch' } })).status, 400);
  assert.equal((await call('POST', '/admin/ladder/new', { as: 'teacher', json: { branch: 'no-such-branch', title: 'x' } })).status, 400);

  // After renaming the only card to XX9a, numbering starts at XX1 again:
  // only codes that are the branch code and a number count.
  const next = (await addCard(b.key, `Next ${TAG}`)).body.checkpoint;
  assert.equal(next.code, `${code}1`);
  const after = (await addCard(b.key, `After ${TAG}`)).body.checkpoint;
  assert.equal(after.code, `${code}2`);
});

test('nothing outside this test changed: existing cards, prerequisites, progress and branches', async () => {
  assert.equal(await fingerprint(), fingerprintBefore);
});
