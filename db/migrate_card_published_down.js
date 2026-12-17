// Undoes migrate_card_published.js: drops checkpoints.published and nothing
// else. Every card, draft or not, becomes visible to students again.
// Not part of the Procfile release phase. Run by hand only:
//   node db/migrate_card_published_down.js
require('dotenv').config();
const pool = require('./index');

pool.query('ALTER TABLE checkpoints DROP COLUMN IF EXISTS published')
  .then(() => console.log('checkpoints.published dropped.'))
  .catch(err => { console.error(err.message); process.exitCode = 1; })
  .finally(() => pool.end());
