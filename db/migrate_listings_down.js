// Undoes migrate_listings.js: drops the three listings tables and nothing
// else. Every directory, field and listing (practice ones included) is lost;
// no existing table is touched. Not part of the Procfile release phase — run
// by hand only: node db/migrate_listings_down.js
require('dotenv').config();
const pool = require('./index');

async function down() {
  await pool.query(`
    DROP TABLE IF EXISTS listings;
    DROP TABLE IF EXISTS listing_fields;
    DROP TABLE IF EXISTS listing_directories;
  `);
  console.log('Listings tables dropped.');
}

down()
  .catch(err => { console.error(err.message); process.exit(1); })
  .finally(() => pool.end());
