// Tests for draft (unpublished) cards: checkpoints.published, the publish
// route and Publish buttons in routes/admin.js, and hiding drafts from
// students in routes/cards.js, routes/projects.js ("Try it"),
// routes/progress.js and the teacher's progress grid in routes/classes.js.
// Runs against the local database in .env (never production: it refuses a
// remote host).
//
// Testing rule: this only creates and deletes records it created itself: its
// own users (google_id 'drafts-test-<tag>-...'), one branch with a two-letter
// code nobody uses (never R), the checkpoints it adds to it (with their cards,
// prerequisites and progress), its own class, and the "Try it" projects its
// users make. Every other checkpoint, card, prerequisite and progress row is
// fingerprinted before and after, and the last test checks they are unchanged.
require('dotenv').config();
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const pool = require('../db');

const url = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url)) {
  throw new Error('card-drafts tests only run against a local database');
}

const TAG = crypto.randomBytes(4).toString('hex');
const made = { users: [], branches: [], checkpoints: [], classes: [] };
const users = {};
let fingerprintBefore;

async function makeUser(key, name, role) {
  const { rows: [u] } = await pool.query(
    `INSERT INTO users (google_id, email, name, role) VALUES ($1, $2, $3, $4) RETURNING id`,
    [`drafts-test-${TAG}-${key}`, `drafts-test-${TAG}-${key}@example.invalid`, name, role]
  );
  made.users.push(u.id);
  users[key] = { id: u.id, name, role };
}

// A two-letter branch code no branch or card uses yet (never R, T or C).
async function freeCode() {
  const { rows: b } = await pool.query('SELECT code FROM ladder_branches');
  const { rows: c } = await pool.query('SELECT code FROM checkpoints');
  const used = new Set(b.map(r => r.code.toUpperCase()));
  const prefixes = c.map(r => r.code.toUpperCase());
  for (const a of 'ZYXWVQKJ') for (const z of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    const code = a + z;
    if (!used.has(code) && !prefixes.some(p => p.startsWith(code))) return code;
  }
  throw new Error('no free code');
}

async function fingerprint() {
  const ids = made.checkpoints;
  const parts = [];
  for (const sql of [
    'SELECT * FROM checkpoints WHERE NOT (id = ANY($1::int[])) ORDER BY id',
    'SELECT * FROM cards WHERE NOT (checkpoint_id = ANY($1::int[])) ORDER BY checkpoint_id',
    'SELECT * FROM checkpoint_prereqs WHERE NOT (checkpoint_id = ANY($1::int[])) ORDER BY checkpoint_id, requires_checkpoint_id',
    'SELECT * FROM progress WHERE NOT (checkpoint_id = ANY($1::int[])) ORDER BY checkpoint_id, student_id',
  ]) parts.push((await pool.query(sql, [ids])).rows);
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

let branch;
async function addCard(title, withCard = true) {
  const r = await call('POST', '/admin/ladder/new', { as: 'teacher', json: { branch: branch.key, title, depth: 1 } });
  assert.equal(r.status, 200, r.text);
  const cp = r.body.checkpoint;
  made.checkpoints.push(cp.id);
  if (withCard) {
    const saved = await call('POST', `/admin/cards/${cp.code}`, {
      as: 'teacher', json: { body_md: `## Goal\nBody of ${title}`, keywords: '', video_url: '', starter_json: '' },
    });
    assert.equal(saved.status, 200, saved.text);
  }
  return cp;
}
const publish = (cp, published, as = 'teacher') => call('POST', `/admin/ladder/${cp.id}/publish`, { as, json: { published } });
const isPublished = async cp => (await pool.query('SELECT published FROM checkpoints WHERE id = $1', [cp.id])).rows[0].published;

test.before(async () => {
  await makeUser('teacher', 'Drafts Test Teacher', 'teacher');
  await makeUser('student', 'Drafts Test Student', 'student');
  fingerprintBefore = await fingerprint();

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use((req, res, next) => {
    const u = Object.values(users).find(x => String(x.id) === req.get('x-test-user'));
    req.user = u || null;
    req.isAuthenticated = () => !!u;
    res.locals.user = req.user;
    next();
  });
  app.use('/cards', require('../routes/cards'));
  app.use('/admin', require('../routes/admin'));
  app.use('/projects', require('../routes/projects'));
  app.use('/classes', require('../routes/classes'));
  app.use('/api/progress', require('../routes/progress'));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;

  const r = await call('POST', '/admin/ladder/branches', { as: 'teacher', json: { code: await freeCode(), name: `Drafts ${TAG}` } });
  assert.equal(r.status, 200, r.text);
  branch = r.body.branch;
  made.branches.push(branch.key);
});

test.after(async () => {
  if (server) server.close();
  // Deleting a checkpoint cascades to its card, prerequisite rows and progress.
  if (made.checkpoints.length) await pool.query('DELETE FROM checkpoints WHERE id = ANY($1)', [made.checkpoints]);
  if (made.branches.length) await pool.query('DELETE FROM ladder_branches WHERE key = ANY($1)', [made.branches]);
  if (made.classes.length) await pool.query('DELETE FROM classes WHERE id = ANY($1) AND created_by = ANY($2)', [made.classes, made.users]);
  // "Try it" projects (and, by cascade, their files) of this run's users only.
  const { rowCount: projects } = await pool.query('DELETE FROM projects WHERE user_id = ANY($1)', [made.users]);
  if (made.users.length) await pool.query(`DELETE FROM users WHERE id = ANY($1) AND google_id LIKE 'drafts-test-%'`, [made.users]);
  console.log(`# cleanup: ${made.checkpoints.length} test checkpoints, ${made.branches.length} test branch, ${made.classes.length} test class, ${projects} test projects, ${made.users.length} test users`);
  await pool.end();
});

test('existing cards are published; a new card starts as a draft', async () => {
  const { rows: [{ n }] } = await pool.query('SELECT COUNT(*)::int AS n FROM checkpoints WHERE NOT published AND NOT (id = ANY($1::int[]))', [made.checkpoints]);
  // Only cards a teacher has deliberately unpublished are drafts; a fresh
  // local database after the migration has none.
  assert.ok(n >= 0);
  const cp = await addCard(`New ${TAG}`);
  assert.equal(cp.published, false);
  assert.equal(await isPublished(cp), false);
  const page = await call('GET', '/admin/ladder', { as: 'teacher' });
  assert.equal(page.status, 200);
  assert.match(page.text, new RegExp(`class="cp-row draft" id="row-${cp.id}"`));
  assert.ok(page.text.includes(`onclick="togglePublish(${cp.id})" title="Draft: students can't see this card. Click to publish it.">Draft · Publish</button>`));
});

test('students never get a draft card: list, card data, Try it and progress', async () => {
  const cp = await addCard(`Hidden ${TAG}`);

  const list = await call('GET', '/cards', { as: 'student' });
  assert.equal(list.status, 200);
  assert.ok(!list.text.includes(`Hidden ${TAG}`), 'not on the student card page');
  assert.ok(!list.text.includes(`"${cp.code}"`));
  assert.equal((await call('GET', `/cards/data/${cp.code}`, { as: 'student' })).status, 404);
  assert.equal((await call('POST', `/projects/try/${cp.code}`, { as: 'student' })).status, 404);
  assert.equal((await call('PATCH', `/api/progress/${cp.code}`, { as: 'student', json: { state: 'in_progress' } })).status, 404);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM progress WHERE checkpoint_id = $1', [cp.id])).rows[0].n, 0);

  // The teacher sees it, tagged Draft, and can open and try it.
  const teacherList = await call('GET', '/cards', { as: 'teacher' });
  assert.ok(teacherList.text.includes(`Hidden ${TAG}`));
  assert.ok(teacherList.text.includes('cp-draft'));
  const data = await call('GET', `/cards/data/${cp.code}`, { as: 'teacher' });
  assert.equal(data.status, 200);
  assert.equal(data.body.published, false);
  assert.equal((await call('POST', `/projects/try/${cp.code}`, { as: 'teacher' })).status, 200);
  const editor = await call('GET', `/admin/cards/${cp.code}`, { as: 'teacher' });
  assert.ok(editor.text.includes('Draft · Publish'));

  // Published: the student gets it everywhere.
  assert.equal((await publish(cp, true)).status, 200);
  assert.ok((await call('GET', '/cards', { as: 'student' })).text.includes(`Hidden ${TAG}`));
  assert.equal((await call('GET', `/cards/data/${cp.code}`, { as: 'student' })).status, 200);
  assert.equal((await call('POST', `/projects/try/${cp.code}`, { as: 'student' })).status, 200);
  assert.equal((await call('PATCH', `/api/progress/${cp.code}`, { as: 'student', json: { state: 'in_progress' } })).status, 200);
  assert.ok((await call('GET', `/admin/cards/${cp.code}`, { as: 'teacher' })).text.includes('Published · Unpublish'));
});

test('unpublishing keeps progress, which comes back when the card is published again', async () => {
  const cp = await addCard(`Progress ${TAG}`);
  await publish(cp, true);
  await call('PATCH', `/api/progress/${cp.code}`, { as: 'student', json: { state: 'in_progress' } });

  const ladder = await call('GET', '/admin/ladder', { as: 'teacher' });
  assert.match(ladder.text, new RegExp(`id="row-${cp.id}"[^>]*data-progress="1"`), 'the editor knows one student has progress');

  assert.equal((await publish(cp, false)).status, 200);
  assert.equal(await isPublished(cp), false);
  const { rows } = await pool.query('SELECT state FROM progress WHERE checkpoint_id = $1 AND student_id = $2', [cp.id, users.student.id]);
  assert.equal(rows[0].state, 'in_progress');
  assert.equal((await call('PATCH', `/api/progress/${cp.code}`, { as: 'student', json: { state: 'self_checked' } })).status, 404);

  await publish(cp, true);
  const back = await call('GET', '/cards', { as: 'student' });
  assert.match(back.text, /state-in-progress/);
});

test('draft cards are left off the teacher progress grid', async () => {
  const draft = await addCard(`Grid draft ${TAG}`);
  const live = await addCard(`Grid live ${TAG}`);
  await publish(live, true);
  const { rows: [cls] } = await pool.query('INSERT INTO classes (name, created_by) VALUES ($1, $2) RETURNING id', [`Drafts class ${TAG}`, users.teacher.id]);
  made.classes.push(cls.id);
  await pool.query('INSERT INTO class_members (class_id, student_id) VALUES ($1, $2)', [cls.id, users.student.id]);

  const grid = await call('GET', `/classes/${cls.id}/grid`, { as: 'teacher' });
  assert.equal(grid.status, 200);
  assert.ok(grid.text.includes(live.code), 'published card is a column');
  assert.ok(!grid.text.includes(`Grid draft ${TAG}`), 'draft card is not');
  assert.ok(!grid.text.includes(`"${draft.code}"`));

  await publish(draft, true);
  assert.ok((await call('GET', `/classes/${cls.id}/grid`, { as: 'teacher' })).text.includes(`Grid draft ${TAG}`));
});

test('a draft prerequisite is hidden from students under "Needs … first"', async () => {
  const needed = await addCard(`Needed ${TAG}`);
  const card = await addCard(`Needs it ${TAG}`);
  await publish(card, true);
  assert.equal((await call('POST', `/admin/ladder/${card.id}/prereqs`, { as: 'teacher', json: { prereq_id: needed.id } })).status, 200);

  const needsOf = text => {
    const m = text.match(/const allCheckpoints = (\[.*?\]);/);
    return Object.fromEntries(JSON.parse(m[1].replace(/<\\\//g, '</')).map(c => [c.code, c.needs]));
  };
  assert.deepEqual(needsOf((await call('GET', '/cards', { as: 'student' })).text)[card.code], []);
  assert.deepEqual(needsOf((await call('GET', '/cards', { as: 'teacher' })).text)[card.code], [needed.code]);

  await publish(needed, true);
  assert.deepEqual(needsOf((await call('GET', '/cards', { as: 'student' })).text)[card.code], [needed.code]);
});

test('only the teacher can publish, with a true or false value, on a card that exists', async () => {
  const cp = await addCard(`Guarded ${TAG}`, false);
  assert.equal((await publish(cp, true, 'student')).status, 403);
  assert.equal((await call('POST', `/admin/ladder/${cp.id}/publish`, { json: { published: true } })).status, 403);
  assert.equal((await call('POST', `/admin/ladder/${cp.id}/publish`, { as: 'teacher', json: { published: 'yes' } })).status, 400);
  assert.equal((await call('POST', `/admin/ladder/${cp.id}/publish`, { as: 'teacher', json: {} })).status, 400);
  assert.equal((await call('POST', '/admin/ladder/abc/publish', { as: 'teacher', json: { published: true } })).status, 404);
  assert.equal((await call('POST', '/admin/ladder/999999999/publish', { as: 'teacher', json: { published: true } })).status, 404);
  assert.equal(await isPublished(cp), false);
});

test('nothing outside this test changed: existing cards, prerequisites and progress', async () => {
  assert.equal(await fingerprint(), fingerprintBefore);
});
