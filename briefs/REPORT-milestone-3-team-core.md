# Report: milestone 3, team core

Brief: `briefs/newborn-swing-brief-milestone-3-team-core.md`. Commit `2b84f48` "Add team project core: commits, merging and teacher setup", deployed to Heroku on 2026-12-11 (release v93).

## 1. The migration

`db/migrate_team_core.js`, added to the end of the Procfile release phase.

- In one transaction, it creates the twelve tables (`team_projects`, `team_project_members`, `branches`, `working_files`, `commits`, `commit_files`, `pull_requests`, `pr_reviews`, `pr_comments`, `pr_reads`, `team_events`, `team_tasks`) and their indexes.
- It also adds four foreign keys that close the loops between the new tables: `team_projects.main_branch_id`, plus the head, pushed and base commit keys on `branches`.
- Every `CREATE` uses `IF NOT EXISTS`. Each loop-closing key is added only if a constraint with that name doesn't already exist, so running it again changes nothing.
- It doesn't alter, update or delete anything in an existing table, and it adds no seed data.
- Foreign keys to existing tables never cascade into them:
  - `users` and `blobs` references have no `ON DELETE` action.
  - Deleting a listing directory only clears `team_projects.listing_directory_id`.
  - Deleting a team project removes its own team rows. The app never does this; it's there so tests can clean up after themselves.
- Down migration: `db/migrate_team_core_down.js` drops only the twelve team tables. It isn't in the release phase; it's run by hand.

## 2. Files changed or added

| File | What changed |
| --- | --- |
| `db/migrate_team_core.js` | New: creates the twelve team tables, indexes and loop-closing foreign keys |
| `db/migrate_team_core_down.js` | New: drops the twelve team tables and nothing else |
| `Procfile` | Release phase now also runs `migrate_team_core.js` |
| `package.json`, `package-lock.json` | Added `node-diff3`; added `npm test` (`node --test`) |
| `lib/team/index.js` | New: the module's public entry point |
| `lib/team/files.js` | New: line-ending normalization, path rules (single plain file name, no folders or `..`), file count and size limits |
| `lib/team/store.js` | New: `snapshotFiles`, `createCommit`, `readCommitFiles`; blobs reused by hash |
| `lib/team/diff.js` | New: `diffFiles`, with per-path status and side-by-side line rows for changed files |
| `lib/team/merge.js` | New: `mergeFiles(base, ours, theirs)`, a line-based three-way merge |
| `lib/team/setup.js` | New: create project, list projects and directories, add, re-add and remove members, set roles, `getProject` |
| `routes/adminTeams.js` | New: teacher-only `/admin/teams` routes |
| `server.js` | Mounts `/admin/teams` |
| `views/admin-teams.ejs` | New: list of team projects |
| `views/admin-team-new.ejs` | New: create form, with title, kind (`html`; Python shown disabled as "coming later"), listing directory and editable starter files |
| `views/admin-team.ejs` | New: project page with members, roles, branches, main's files, timeline and searchable add-student list |
| `views/admin-team-branch.ejs` | New: read-only view of one branch's working files |
| `views/partials/team-nav.ejs` | New: shared navigation for the team pages |
| `views/teacher-dashboard.ejs` | Added the **Team projects** link (the only change to an existing page) |
| `test/team-merge.test.js` | New: merge and diff unit tests |
| `test/team-store.test.js` | New: database tests for commits, blobs and teacher setup |
| `briefs/newborn-swing-brief-milestone-3-team-core.md` | The brief, added to the repo |

## 3. Merge library: `node-diff3`

I chose `node-diff3` (v4) because:

- it's small and has no dependencies;
- it implements the classic diff3 algorithm;
- `diff3Merge` returns the merged result as a list of clean chunks and conflict regions with base, ours and theirs lines, which is exactly the structure milestone 6's conflict screen needs, without parsing `<<<<<<<` markers.

**Where it draws conflict boundaries (tested):**

- Two edits with one unchanged line between them merge cleanly.
- **Edits on directly adjacent lines conflict**, even though they don't overlap. This is the same as Git. The conflict region covers both lines on every side. Students may find this surprising ("I changed line 2, they changed line 3"), so the conflict screen should explain it.
- Two insertions at the same spot conflict. In that region, base is an empty list.

## 4. Check results

Today (2026-12-14), all 36 tests pass with `npm test`, the 22 in the team test files included. I also ran the migration twice in a row on the local database without errors.

**Data safety**

- [x] **The migration only creates the twelve tables, their indexes and the foreign keys.** I checked this by reading the file. Note: there are four loop-closing foreign keys, not just `main_branch_id`. The other three point `branches.head_commit_id`, `pushed_commit_id` and `base_commit_id` at `commits`. The brief's table lists those columns but doesn't mention the constraints.
- [~] **It runs twice on a restored copy of production data, with no error and no change the second time.**
  - Production itself: it ran in the release phase on 12-11, and again on every deploy since (most recently release v95 on 12-14). Each run ended with "Team core migration done." and no error.
  - **I can't find a record of a separate run on a restored copy of production.** The only count files left are `counts-m3-before.txt` (12-10), `counts-m3-before-deploy.txt` and `counts-m3-after.txt` (both 12-11, around the deploy).
  - On the local database it runs twice in a row without error.
- [x] **Row counts of every existing table are identical before and after.** I compared `counts-m3-before-deploy.txt` with `counts-m3-after.txt`, taken from production just before and just after the deploy:
  - all 32 existing tables, including `blobs`, `published_sites`, `published_site_files`, `listing_directories`, `listing_fields` and `listings`, have identical counts;
  - the only difference is the twelve new tables, each with 0 rows.
  - The 12-10 file differs slightly (`files` +6, `progress` +2, `projects` +2, `session` +3). That's student activity between the two days, not the migration.
- [x] **The down migration drops only the twelve tables.** I checked this by reading the file. I didn't run it against a production copy.

**Core code**

- [x] **Every row of the merge table has a passing unit test,** plus each extra case in section 5: non-overlapping edits, the same line, adjacent edits, mixed line endings, no trailing newline, an empty file. I also added tests for insertions at the same spot, and for several paths at once.
- [x] **Commits read back exactly as written, and the same content is stored once in `blobs`.** Both are tested.
- [x] **Line endings are normalized** (`\r\n` and `\r` become `\n`) before hashing, storing and merging. This is tested.

**Teacher setup** (each of these is covered by a database test in `test/team-store.test.js`)

- [x] Creating a project makes `main` with an initial commit of the starter files and sets `main_branch_id`.
- [x] Adding a student creates their branch with working files identical to main.
- [x] Roles can be changed, and a member can be both contributor and reviewer.
- [x] Removing a member makes their branch read-only and keeps its files; re-adding them restores it.
- [x] The project page data includes members, roles, branches, main's files and the timeline (`getProject`).
- [x] A linked listing directory is saved, and a practice directory is refused.

**Security**

- [x] **Students get 403.** `router.use(requireTeacher)` covers every `/admin/teams` route, and `requireTeacher` answers 403 to students and to anyone signed out. I didn't re-test this today by calling the routes directly as a student.
- [x] **Titles, file names, file contents and student names are escaped** (`<%=`); the only `<%-` in the team views are partial includes. I didn't re-test the `<script>alert(1)</script>` title in a browser today.
- No team page renders a branch's HTML; files are shown as text. The sandboxed preview helper therefore isn't used yet and wasn't needed.

**Nothing else broke**

- [~] Nothing outside the files above changed, apart from the one dashboard link. I didn't click through publishing, listings, preview, cards, the ladder editor, the progress grid, menu data and Python problems again today. Since then, Python problems and sequences have been used and fixed in production (commit `d6ffd56`, which fixed a problem from the earlier dashboard redesign, not this milestone).

## 5. Unsure about, or done differently from the brief

- **Branch names:** the brief says "named after the student". They're a lowercase slug of first name and last initial (for example `alex-s`), with `-2`, `-3` added when the name is taken in the project or is `main`. A name with no usable letters becomes `student`. This keeps full names off the branch list and stays unique within a project, as the index requires.
- **Conflicted paths are left out of the merged files** instead of being filled in with one side's version. Each conflict carries the whole file in `chunks` (clean lines plus region references), so milestone 6 can rebuild the file once each region is resolved. No output ever contains `<<<<<<<` markers.
- **Paths are a single plain file name** (no `/` at all), because the IDE has no folders yet. Limits added: 50 files per project, 100-character names, 200,000 characters per file.
- **Three extra foreign keys** on `branches` for the commit pointers (see check 1). They're guarded like the `main_branch_id` key, so re-runs are no-ops.
- **Still open:** the restored-copy double-run (check 2) has no record. I can run it again if you want proof beyond the production deploys.
