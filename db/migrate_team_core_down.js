// Undoes migrate_team_core.js: drops the twelve team tables and nothing else.
// Every team project, branch, commit and event is lost. The blobs that commits
// used stay in blobs (an existing milestone 1 table, never touched here); no
// other existing table is touched. Not part of the Procfile release phase —
// run by hand only: node db/migrate_team_core_down.js
require('dotenv').config();
const pool = require('./index');

async function down() {
  // CASCADE here only drops the foreign-key constraints among these twelve
  // tables (they reference each other in a loop); no other table references them.
  await pool.query(`
    DROP TABLE IF EXISTS
      team_tasks, team_events, pr_reads, pr_comments, pr_reviews, pull_requests,
      commit_files, working_files, commits, branches, team_project_members, team_projects
    CASCADE;
  `);
  console.log('Team tables dropped.');
}

down()
  .catch(err => { console.error(err.message); process.exit(1); })
  .finally(() => pool.end());
