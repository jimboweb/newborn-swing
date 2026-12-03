// Undoes migrate_published_sites.js: drops the three site-publishing tables
// and nothing else. Every published site and its snapshot is lost; no
// existing table is touched. Not part of the Procfile release phase — run by
// hand only: node db/migrate_published_sites_down.js
require('dotenv').config();
const pool = require('./index');

async function down() {
  await pool.query(`
    DROP TABLE IF EXISTS published_site_files;
    DROP TABLE IF EXISTS published_sites;
    DROP TABLE IF EXISTS blobs;
  `);
  console.log('Published sites tables dropped.');
}

down()
  .catch(err => { console.error(err.message); process.exit(1); })
  .finally(() => pool.end());
