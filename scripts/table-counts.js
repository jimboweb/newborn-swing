// Prints the exact row count of every table in the public schema, sorted by
// name, so counts taken before and after a migration can be diffed.
//
//   node scripts/table-counts.js                      (uses DATABASE_URL from .env)
//   DATABASE_URL=$(heroku config:get DATABASE_URL --app newborn-swing) node scripts/table-counts.js
//
// Read-only: it only runs SELECT count(*).
require('dotenv').config();
const pool = require('../db');

async function main() {
  const { rows: tables } = await pool.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`
  );
  const width = Math.max(...tables.map(t => t.table_name.length), 5);
  for (const { table_name: name } of tables) {
    const { rows } = await pool.query(`SELECT count(*)::bigint AS n FROM "${name.replace(/"/g, '""')}"`);
    console.log(`${name.padEnd(width)}  ${rows[0].n}`);
  }
}

main()
  .catch(err => { console.error(err.message); process.exit(1); })
  .finally(() => pool.end());
