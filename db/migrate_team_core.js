// Team projects, core tables (briefs/newborn-swing-brief-milestone-3-team-core.md).
// All twelve team tables are created now, including ones the UI won't use
// until milestones 4 to 9, so later milestones only add code and never ALTER
// these tables. Columns for later features are nullable or have defaults.
//
// New tables only. Nothing here alters, updates or deletes anything in an
// existing table, and there is no seed data. Every CREATE is IF NOT EXISTS
// and every foreign key added after its table exists is guarded by a
// pg_constraint check, so a re-run release phase is a no-op.
//
// Foreign keys to existing tables (users, blobs, listing_directories) never
// cascade into them. users and blobs references have no ON DELETE action (a
// team's history can't vanish with a user, and nothing deletes users or
// blobs); a deleted listing directory only clears team_projects'
// listing_directory_id. Inside the team tables, deleting a team project
// removes everything that belongs to it. The app never does that; it exists
// so test scripts can remove the projects they made.
//
// Undo with migrate_team_core_down.js.
require('dotenv').config();
const pool = require('./index');

// Adds a foreign key only if a constraint of that name doesn't exist yet.
function guardedFk(table, name, definition) {
  return `
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${name}') THEN
        ALTER TABLE ${table} ADD CONSTRAINT ${name} ${definition};
      END IF;
    END $$;`;
}

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS team_projects (
        id                   SERIAL PRIMARY KEY,
        title                TEXT NOT NULL,
        kind                 TEXT NOT NULL DEFAULT 'html' CHECK (kind IN ('html', 'python')),
        main_branch_id       INTEGER,  -- FK to branches, added below
        listing_directory_id INTEGER REFERENCES listing_directories(id) ON DELETE SET NULL,
        created_by           INTEGER REFERENCES users(id),
        settings             JSONB NOT NULL DEFAULT '{}',
        public_slug          TEXT UNIQUE,
        published_at         TIMESTAMPTZ,
        unpublished_at       TIMESTAMPTZ,
        archived_at          TIMESTAMPTZ,
        created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS team_project_members (
        project_id INTEGER NOT NULL REFERENCES team_projects(id) ON DELETE CASCADE,
        user_id    INTEGER NOT NULL REFERENCES users(id),
        roles      TEXT[] NOT NULL DEFAULT '{contributor}',
        stage      INTEGER NOT NULL DEFAULT 1,
        added_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        removed_at TIMESTAMPTZ,
        PRIMARY KEY (project_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS team_project_members_user_idx ON team_project_members (user_id);

      CREATE TABLE IF NOT EXISTS branches (
        id               SERIAL PRIMARY KEY,
        project_id       INTEGER NOT NULL REFERENCES team_projects(id) ON DELETE CASCADE,
        name             TEXT NOT NULL,
        owner_user_id    INTEGER REFERENCES users(id),  -- null for main
        head_commit_id   INTEGER,  -- FKs to commits, added below
        pushed_commit_id INTEGER,
        base_commit_id   INTEGER,  -- the main commit last brought into this branch
        read_only        BOOLEAN NOT NULL DEFAULT false,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS branches_project_name_idx ON branches (project_id, name);
      CREATE UNIQUE INDEX IF NOT EXISTS branches_project_owner_idx ON branches (project_id, owner_user_id);

      CREATE TABLE IF NOT EXISTS working_files (
        branch_id  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
        path       TEXT NOT NULL,
        content    TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (branch_id, path)
      );

      CREATE TABLE IF NOT EXISTS commits (
        id         SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES team_projects(id) ON DELETE CASCADE,
        branch_id  INTEGER NOT NULL REFERENCES branches(id),
        parent_ids INTEGER[] NOT NULL DEFAULT '{}',
        author_ids INTEGER[] NOT NULL DEFAULT '{}',
        message    TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS commits_project_idx ON commits (project_id);
      CREATE INDEX IF NOT EXISTS commits_branch_idx ON commits (branch_id);

      CREATE TABLE IF NOT EXISTS commit_files (
        commit_id INTEGER NOT NULL REFERENCES commits(id) ON DELETE CASCADE,
        path      TEXT NOT NULL,
        blob_hash TEXT NOT NULL REFERENCES blobs(hash),
        PRIMARY KEY (commit_id, path)
      );

      CREATE TABLE IF NOT EXISTS pull_requests (
        id               SERIAL PRIMARY KEY,
        project_id       INTEGER NOT NULL REFERENCES team_projects(id) ON DELETE CASCADE,
        branch_id        INTEGER NOT NULL REFERENCES branches(id),
        author_id        INTEGER REFERENCES users(id),
        base_commit_id   INTEGER REFERENCES commits(id),
        head_commit_id   INTEGER REFERENCES commits(id),
        status           TEXT NOT NULL DEFAULT 'open',
        message          TEXT NOT NULL DEFAULT '',
        check_results    JSONB,
        edits_tests      BOOLEAN NOT NULL DEFAULT false,
        merged_commit_id INTEGER REFERENCES commits(id),
        created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS pull_requests_project_idx ON pull_requests (project_id, status);

      CREATE TABLE IF NOT EXISTS pr_reviews (
        id          SERIAL PRIMARY KEY,
        pr_id       INTEGER NOT NULL REFERENCES pull_requests(id) ON DELETE CASCADE,
        reviewer_id INTEGER REFERENCES users(id),
        decision    TEXT NOT NULL,
        body        TEXT NOT NULL DEFAULT '',
        ran_program BOOLEAN NOT NULL DEFAULT false,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS pr_reviews_pr_idx ON pr_reviews (pr_id);

      CREATE TABLE IF NOT EXISTS pr_comments (
        id         SERIAL PRIMARY KEY,
        pr_id      INTEGER NOT NULL REFERENCES pull_requests(id) ON DELETE CASCADE,
        author_id  INTEGER REFERENCES users(id),
        body       TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS pr_comments_pr_idx ON pr_comments (pr_id);

      CREATE TABLE IF NOT EXISTS pr_reads (
        pr_id        INTEGER NOT NULL REFERENCES pull_requests(id) ON DELETE CASCADE,
        user_id      INTEGER NOT NULL REFERENCES users(id),
        last_read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (pr_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS team_events (
        id         SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES team_projects(id) ON DELETE CASCADE,
        actor_id   INTEGER REFERENCES users(id),
        type       TEXT NOT NULL,
        pr_id      INTEGER REFERENCES pull_requests(id) ON DELETE SET NULL,
        commit_id  INTEGER REFERENCES commits(id),
        data       JSONB NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS team_events_project_idx ON team_events (project_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS team_tasks (
        id            SERIAL PRIMARY KEY,
        project_id    INTEGER NOT NULL REFERENCES team_projects(id) ON DELETE CASCADE,
        title         TEXT NOT NULL,
        notes         TEXT NOT NULL DEFAULT '',
        status        TEXT NOT NULL DEFAULT 'todo',
        owner_user_id INTEGER REFERENCES users(id),
        created_by    INTEGER REFERENCES users(id),
        pr_id         INTEGER REFERENCES pull_requests(id) ON DELETE SET NULL,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS team_tasks_project_idx ON team_tasks (project_id);
    `);

    // Foreign keys that close the loops between the new tables.
    await client.query(
      guardedFk('team_projects', 'team_projects_main_branch_fk', 'FOREIGN KEY (main_branch_id) REFERENCES branches(id)') +
      guardedFk('branches', 'branches_head_commit_fk', 'FOREIGN KEY (head_commit_id) REFERENCES commits(id)') +
      guardedFk('branches', 'branches_pushed_commit_fk', 'FOREIGN KEY (pushed_commit_id) REFERENCES commits(id)') +
      guardedFk('branches', 'branches_base_commit_fk', 'FOREIGN KEY (base_commit_id) REFERENCES commits(id)')
    );
    await client.query('COMMIT');
    console.log('Team core migration done.');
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
