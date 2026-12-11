# Newborn Swing Brief: Milestone 3, Team Project Core and Teacher Setup

Dec 10, 2026

This milestone lays the foundation for team projects: the database tables, the code that stores commits and merges changes, and a teacher page to create a team project, add students and give them roles. Adding a student creates their own branch automatically.

Students won't work on their branches yet. Editing a branch, proposing changes, review and pull come in milestones 4 to 6. This milestone builds what those depend on, and tests it thoroughly, because every later milestone trusts it.

This builds on milestones 1 and 2 and the preview sandbox fix. Build only what this brief describes. **The existing data in the production database must not be lost or changed.**

## 1. Protecting existing data (read this first)

The same rules as milestones 1 and 2. They apply to every table that exists before this milestone, **including the milestone 1 and 2 tables** (`blobs`, `published_sites`, `published_site_files`, `listing_directories`, `listing_fields`, `listings`).

1. **Additive only.** The migration may create new tables and indexes. Nothing else: no `DROP`, `TRUNCATE`, `DELETE`, `UPDATE` or `ALTER TABLE` on any existing table, and no seed data.
2. New tables may have foreign keys to existing tables. `ON DELETE` behavior may affect only rows in the new tables.
3. **Never edit an existing migration file.** Add one new migration file.
4. **Safe to run twice:** `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`. Any foreign key added after its table is created (see `main_branch_id` below) must also be safe to re-run.
5. **A down migration that only drops the new tables.**
6. **If you believe an existing table must change, stop,** explain why, and wait for approval.

**Test on a copy of production data this time.** This migration creates twelve tables, so it's larger than the last two. Before deploying, restore a production backup to a local database, run the migration on it twice, and compare row counts with `scripts/table-counts.js`. If `pg_restore` and `psql` still aren't installed, tell me before deploying rather than skipping this.

**Before deploying (I'll do these myself):** take a backup with `heroku pg:backups:capture --app newborn-swing`, record row counts, and compare them after deploying.

**Testing rule:** test scripts may only create and delete records they created themselves. They must never modify or delete existing records, locally or anywhere else.

## 2. Read first, then report before writing code

**Read:**

- The milestone 1 code for `blobs` and how file contents are hashed and stored. Team commits reuse `blobs`.
- How project files are stored and saved today, and the project IDE's file list.
- The users table and how students and teachers are told apart.
- The admin pages, the dashboard, and how teacher-only routes are protected.
- The milestone 2 `listing_directories` table, which a team project can link to.

**Then report, and wait for my go-ahead before writing code:**

1. The migration you plan to add.
2. The files you plan to change or add.
3. Which merge library you'll use (for example `node-diff3`) and why.
4. Anything in this brief that conflicts with the code.

## 3. Why every team table is created now

All twelve team tables are created in this milestone, even ones the UI won't use until later. That way milestones 4 to 9 only add code, never `ALTER` these tables, and every later migration stays additive. Columns for later features are nullable or have defaults.

## 4. New tables

| Table | Columns | Notes |
| --- | --- | --- |
| `team_projects` | id, title, kind, main_branch_id (null at first), listing_directory_id (null), created_by, settings (jsonb, default `{}`), public_slug (unique, null), published_at, unpublished_at, archived_at, created_at | kind: `html` now; `python` reserved for later. `main_branch_id` references `branches`; add that foreign key after both tables exist. `public_slug` and the publish columns are for milestone 9 |
| `team_project_members` | project_id, user_id, roles (text[]), stage (int, default 1), added_at, removed_at | Primary key (project_id, user_id). roles: `contributor`, `reviewer`; a student can have both. `stage` is for later git-vocabulary stages |
| `branches` | id, project_id, name, owner_user_id (null for main), head_commit_id, pushed_commit_id, base_commit_id, read_only (bool, default false), created_at | `base_commit_id` = the main commit last brought into this branch |
| `working_files` | branch_id, path, content, updated_at | Primary key (branch_id, path). A student branch's editable state. Main has none |
| `commits` | id, project_id, branch_id, parent_ids (int[]), author_ids (int[]), message, created_at | One parent normally, two for a merge |
| `commit_files` | commit_id, path, blob_hash | Primary key (commit_id, path). A commit's full snapshot. References `blobs` |
| `pull_requests` | id, project_id, branch_id, author_id, base_commit_id, head_commit_id, status, message, check_results (jsonb), edits_tests (bool, default false), merged_commit_id, created_at, updated_at | For milestone 5 |
| `pr_reviews` | id, pr_id, reviewer_id, decision, body, ran_program (bool, default false), created_at | For milestone 5 |
| `pr_comments` | id, pr_id, author_id, body, created_at | For milestone 5 |
| `pr_reads` | pr_id, user_id, last_read_at | Primary key (pr_id, user_id). For milestone 5 |
| `team_events` | id, project_id, actor_id, type, pr_id, commit_id, data (jsonb), created_at | The activity timeline |
| `team_tasks` | id, project_id, title, notes, status, owner_user_id, created_by, pr_id, created_at, updated_at | For milestone 7 |

**Rules that hold from now on:**

- Commits, `commit_files` and `blobs` are never changed or deleted. Undoing anything creates a new commit.
- Main's head moves only by creating the project (the initial commit), merging an approved pull request (milestone 5), or a teacher undo (milestone 9).
- Paths are relative, use `/`, never start with `/`, never contain `..`, and have no folders for now (the IDE has none).

## 5. The core code (server-side, no UI)

Put this in its own module (for example `lib/team/`), separate from routes, so later milestones and tests can call it directly.

### Snapshots and commits

- `snapshotFiles(files)`: stores each file's content in `blobs` (reusing existing rows by hash) and returns `[{ path, blob_hash }]`.
- `createCommit({ projectId, branchId, files, message, authorIds, parentIds })`: in one transaction, snapshots the files, inserts the commit and its `commit_files`, and returns the commit.
- `readCommitFiles(commitId)`: returns `{ path: content }` for a commit.
- Normalize line endings to `\n` before hashing and storing, so Windows line endings never cause false differences.

### Diffs

- `diffFiles(oldFiles, newFiles)`: for each path, reports added, removed, changed or unchanged, and for changed files a line-by-line diff suitable for a side-by-side view. Milestone 5's review screen will use this.

### Three-way merge

`mergeFiles(base, ours, theirs)` takes three `{ path: content }` maps and returns the merged files and a list of conflicts. It is a line-based three-way merge per file:

| Situation for one path | Result |
| --- | --- |
| Unchanged on both sides | Keep it |
| Changed on one side only | Take that side |
| Changed identically on both sides | Take it |
| Changed differently on both sides | Line merge; overlapping regions become conflicts |
| Added on one side only | Add it |
| Added on both sides, same content | Add it |
| Added on both sides, different content | File-level conflict |
| Deleted on one side, unchanged on the other | Delete it |
| Deleted on both sides | Delete it |
| Deleted on one side, changed on the other | File-level conflict |

- A conflict records the path, its kind (`lines` or `file`), and for line conflicts each region's base, ours and theirs lines plus a few lines of context. This is what milestone 6's conflict screen will show one at a time.
- The merged files for a conflicted path contain no `<<<<<<<` markers. Leave the conflict for the caller to resolve.
- The function never touches the database.

### Unit tests

Write a unit test for **every row** of the merge table, plus:

- two non-overlapping edits to the same file merge cleanly;
- two edits to the same line conflict;
- an edit next to (but not overlapping) another edit, to show where your library draws the line;
- Windows and Unix line endings in the same merge;
- a file with no trailing newline;
- an empty file.

Also test `createCommit` and `readCommitFiles` round-trip exactly, and that the same content is stored once in `blobs`.

## 6. Teacher setup

A **Team projects** link on the teacher dashboard, leading to these pages. All teacher-only.

### Create a team project

- Title, kind (`html` only; show `python` as "coming later" or leave it out), an optional linked listing directory (a dropdown of non-practice directories), and starter files.
- Starter files default to an empty `index.html`, `style.css` and `script.js`. The teacher can edit their contents before creating.
- Creating it, in one transaction: creates the project and its `main` branch, makes an initial commit of the starter files, sets the branch's head, pushed and base commits to it, sets `main_branch_id`, and records a `team_events` row.

### Members and roles

- Add students from the existing student list (searchable). Adding a student:
  - creates their branch (named after the student), with head, pushed and base commits all set to main's current head;
  - copies main's files into `working_files` for that branch;
  - gives them the `contributor` role by default.
- Change any member's roles at any time: contributor, reviewer, or both.
- Remove a member: sets `removed_at` and makes their branch read-only. Their branch, commits and any merged work stay.
- Re-adding a removed member clears `removed_at` and makes their branch editable again, with its work intact.
- Every change records a `team_events` row.

### Viewing

- A project page listing members, their roles and their branches, and main's files, read-only.
- A read-only view of any branch's working files.
- The activity timeline from `team_events`, newest first.

### Students

Students don't see team projects yet. Don't add anything to student pages in this milestone.

## 7. Security

- Every team route is teacher-only, checked on the server. Students get 403.
- Titles, file names, file contents and student names are shown as escaped text (`<%=`), never as HTML.
- Any read-only view that renders a branch's HTML must use the shared sandboxed preview helper from the preview sandbox fix, never a plain iframe or a page at the app's origin.

## 8. Do not touch, and out of scope

**Do not change** these, except for the dashboard link this brief names:

- Site publishing, listings and the data addresses.
- The shared preview helper (use it; don't change it).
- Students' own projects and how their files are saved.
- The checkpoint card system, card editor, ladder editor and card seed data.
- Student progress tracking and the teacher progress grid.
- The menu data feature.
- The Python problems and the Python runner.
- Google sign-in, sessions and cookie settings.
- Every existing migration file and every existing table.

**Out of scope** (later milestones):

- Students editing their branches, the team banner, and Propose change (milestone 4).
- The review queue, review screen, approving and merging, comments (milestone 5).
- Pull and the conflict screen (milestone 6).
- The task board (milestone 7).
- Python team projects, the test gate and spec stand-ins.
- Publishing the team page (milestone 9).

## 9. Acceptance checks and report

**Data safety**

- [ ] The migration only creates the twelve new tables, their indexes, and the `main_branch_id` foreign key.
- [ ] It runs twice on a restored copy of production data with no error and no change the second time.
- [ ] Row counts of every pre-existing table, including the milestone 1 and 2 tables, are identical before and after on that copy.
- [ ] The down migration drops only the twelve new tables.

**Core code**

- [ ] Every merge table row has a passing unit test, plus the extra cases in section 5.
- [ ] A commit's files read back exactly as written; the same content is stored once in `blobs`.
- [ ] Line endings are normalized; Windows and Unix endings don't cause false differences.

**Teacher setup**

- [ ] Creating a project makes `main` with an initial commit of the starter files, and sets `main_branch_id`.
- [ ] Adding a student creates their branch with working files identical to main.
- [ ] Roles can be changed; a member can be both contributor and reviewer.
- [ ] Removing a member makes their branch read-only and keeps its files; re-adding restores it.
- [ ] The project page shows members, roles, branches, main's files and the timeline.
- [ ] A linked listing directory can be chosen and is saved.

**Security**

- [ ] A student gets 403 on every team route, including by calling them directly.
- [ ] A project titled `<script>alert(1)</script>` and a file containing HTML display as plain text.

**Nothing else broke**

- [ ] Publishing, listings, the live preview, cards, the ladder editor, the progress grid, the menu data grid and the Python problems work as before.

**Report back with:**

1. The migration file.
2. A list of every file changed or added, with one line on what changed.
3. The merge library you chose, and anything surprising about where it draws conflict boundaries.
4. The results of each check above, including the production-copy test, and anything you couldn't check.
5. Anything you were unsure about, or did differently from this brief, and why.
