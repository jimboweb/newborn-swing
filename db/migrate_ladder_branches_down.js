// Undoes migrate_ladder_branches.js: drops the ladder_branches table and
// nothing else. Cards keep their checkpoints.branch values. Cards in a branch
// added in the editor (anything but trunk, visual, interactive and data) stay
// in the database but won't show on the ladder again until the table is back.
// Not part of the Procfile release phase. Run by hand only:
//   node db/migrate_ladder_branches_down.js
require('dotenv').config();
const pool = require('./index');

pool.query('DROP TABLE IF EXISTS ladder_branches')
  .then(() => console.log('ladder_branches dropped.'))
  .catch(err => { console.error(err.message); process.exitCode = 1; })
  .finally(() => pool.end());
