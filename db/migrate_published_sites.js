// Adds site publishing (briefs/newborn-swing-brief-milestone-1-site-publishing.md):
// a student's restaurant project can be snapshotted and served, without
// sign-in, at /site/<slug>/.
//
// New tables only. Nothing here alters, updates or deletes anything in an
// existing table, and every statement is IF NOT EXISTS so a re-run release
// phase is a no-op. The foreign keys point from the new tables to projects
// and users; their ON DELETE CASCADE only ever removes rows in the new tables
// (deleting a project or user takes its site with it), so existing deletes
// keep working exactly as before. Undo with migrate_published_sites_down.js.
require('dotenv').config();
const pool = require('./index');

async function migrate() {
  await pool.query(`
    -- File contents, stored once per unique content (sha256 hex of the text).
    -- Later milestones reuse this table.
    CREATE TABLE IF NOT EXISTS blobs (
      hash       TEXT PRIMARY KEY,
      content    TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- One row per project that has ever been published.
    CREATE TABLE IF NOT EXISTS published_sites (
      id             SERIAL PRIMARY KEY,
      project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      slug           TEXT NOT NULL,
      published_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      unpublished_at TIMESTAMPTZ
    );
    CREATE UNIQUE INDEX IF NOT EXISTS published_sites_slug_idx ON published_sites (slug);
    CREATE UNIQUE INDEX IF NOT EXISTS published_sites_project_idx ON published_sites (project_id);

    -- The snapshot from the last Publish.
    CREATE TABLE IF NOT EXISTS published_site_files (
      site_id   INTEGER NOT NULL REFERENCES published_sites(id) ON DELETE CASCADE,
      path      TEXT NOT NULL,
      blob_hash TEXT NOT NULL REFERENCES blobs(hash),
      PRIMARY KEY (site_id, path)
    );
  `);
  console.log('Published sites migration done.');
}

migrate()
  .catch(err => { console.error(err.message); process.exit(1); })
  .finally(() => pool.end());
