// Ladder branches as data (briefs/newborn-swing-brief-ladder-branches.md).
//
// Until now the list of branches (trunk, Visual, Interactive, Data) was written
// into the code. This adds one new table that describes them, so the ladder
// editor can add, rename, reorder and delete branches.
//
// New table only. Nothing here alters, updates or deletes anything in an
// existing table. checkpoints.branch keeps the values it has ('trunk',
// 'visual', 'interactive', 'data'); ladder_branches.key matches those values
// and never changes, so no card ever needs to be rewritten.
//
// Safe to run twice: CREATE ... IF NOT EXISTS, and the four seed rows are
// inserted with ON CONFLICT DO NOTHING, so a re-run (or a rename made in the
// editor) is left alone.
//
// Undo with migrate_ladder_branches_down.js.
require('dotenv').config();
const pool = require('./index');

// The existing branches, with the names, codes and card-order ranges the code
// used before (routes/admin.js BRANCH_OFFSET, db/seed_trunk.js ORDINAL_OFFSET).
const SEED = [
  { key: 'trunk',       code: 'T', name: 'Trunk',       position: 0, ordinal_base: 0 },
  { key: 'visual',      code: 'V', name: 'Visual',      position: 1, ordinal_base: 1000 },
  { key: 'interactive', code: 'I', name: 'Interactive', position: 2, ordinal_base: 2000 },
  { key: 'data',        code: 'D', name: 'Data',        position: 3, ordinal_base: 3000 },
];

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS ladder_branches (
        key          TEXT PRIMARY KEY,           -- the value in checkpoints.branch; never changes
        code         TEXT NOT NULL UNIQUE,       -- first letters of its card codes, e.g. V, R
        name         TEXT NOT NULL,
        description  TEXT NOT NULL DEFAULT '',
        position     INTEGER NOT NULL,           -- order shown to students and in the editor
        ordinal_base INTEGER NOT NULL,           -- its cards' checkpoints.ordinal start here
        created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    let added = 0;
    for (const b of SEED) {
      const { rowCount } = await client.query(
        `INSERT INTO ladder_branches (key, code, name, position, ordinal_base)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [b.key, b.code, b.name, b.position, b.ordinal_base]
      );
      added += rowCount;
    }
    await client.query('COMMIT');
    console.log(`Ladder branches migration done (${added} seed rows added).`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

migrate()
  .catch(err => { console.error(err.message); process.exitCode = 1; })
  .finally(() => pool.end());
