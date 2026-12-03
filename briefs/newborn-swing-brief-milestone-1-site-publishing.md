# Newborn Swing Brief: Milestone 1, Site Publishing

Dec 3, 2026

Add a **Publish** button to every student's own HTML/CSS project. Publishing takes a snapshot of the project's current files and serves it, without sign-in, at `/site/<slug>/`. This is the first milestone of the Team Projects build spec and is independent of everything else in it. Build only what this brief describes. **The existing data in the production database must not be lost or changed.**

## 1. Protecting existing data (read this first)

The production database holds every student's projects, progress and card data. None of it may be lost, changed or rewritten by this milestone. Migrations run automatically on deploy through the Procfile release phase, so a bad migration reaches production the moment the code is deployed. Treat every database change accordingly.

**Rules**

1. **Additive only.** This milestone needs only new tables. The migration may `CREATE TABLE` and `CREATE INDEX` on new tables, and nothing else.
   - No `DROP`, `TRUNCATE`, `DELETE` or `UPDATE` on any existing table.
   - No `ALTER TABLE` on any existing table: no renamed, dropped, retyped or newly constrained columns, and no new columns either.
   - New tables may have foreign keys **to** existing tables (for example `projects.id`, `users.id`), but use `ON DELETE` behavior that never cascades into existing tables.
2. **Never edit an existing migration file.** Add one new migration file.
3. **Safe to run twice.** Use `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`, so a re-run release phase can't fail or duplicate anything.
4. **A down migration that only drops the new tables.** It must never touch existing tables.
5. **No data backfill.** Nothing is copied or converted from existing tables. Published sites only exist once a student clicks Publish.
6. **If you believe an existing table must change, stop.** Explain why and wait for approval. Don't work around this rule.

**Before deploying (I'll do these myself; they're listed so you can make sure your plan supports them)**

1. Take a backup: `heroku pg:backups:capture --app newborn-swing`.
2. Record row counts of every existing table.
3. Test the migration against a copy of production data, not an empty database: restore the backup to a local or staging database, run the migration there, and run the app against it.
4. After deploying, compare row counts of every existing table with the counts from step 2. They must match, apart from normal use in between.

**Provide a script** (for example `scripts/table-counts.js` or a `.sql` file) that prints the row count of every table, so steps 2 and 4 are one command each.

## 2. Read first, then report before writing code

The table and route names in this brief are suggestions. Match the app's existing naming, structure and patterns.

**Read:**

- The existing migrations and schema, especially how projects, project files and users are stored.
- How the project IDE view is rendered (EJS) and how it saves files.
- The auth middleware and how routes check who is signed in and whether they're a teacher.
- The menu data address route, as an example of a public route that needs no sign-in.
- How the session cookie is configured (for section 4).

**Then report, and wait for my go-ahead before writing code:**

1. Where project files are stored, and whether any project can contain non-text files. (Images are expected to be Cloudinary URLs, not stored files.)
2. The migration you plan to add, as SQL or as the migration file.
3. The files you plan to change or add.
4. The session cookie's `HttpOnly`, `SameSite` and `Secure` settings.
5. Anything in this brief that conflicts with the code.

## 3. What to build

### New tables

| Table | Columns | Notes |
| --- | --- | --- |
| `blobs` | hash (text, primary key: sha256 of content), content (text), created_at | File contents, stored once per unique content. Later milestones reuse this table |
| `published_sites` | id, project_id (unique, references the existing projects table), user_id, slug (unique), published_at, unpublished_at (null when live) | One row per project that has ever been published |
| `published_site_files` | site_id (references `published_sites`), path, blob_hash (references `blobs`), primary key (site_id, path) | The snapshot from the last Publish |

Indexes: unique on `published_sites.slug` and `published_sites.project_id`.

### Publishing

- **Publish** (student, for their own project; teacher, for any): in one transaction, read the project's current saved files, insert any new contents into `blobs`, create or update the `published_sites` row (set `published_at` to now, `unpublished_at` to null), and replace that site's rows in `published_site_files`. Only rows in the new tables change. The project's own files are only read.
- **Unpublish** (student or teacher): set `unpublished_at`. Keep the snapshot rows, so publishing again works normally.
- **Slug:** created on first publish from the project's name: lowercase letters, digits and hyphens, 3 to 40 characters. If it's taken, add `-2`, `-3` and so on. Reserve slugs that would be confusing, such as `admin`, `api`, `site`, `login`. Only the teacher can change a slug afterwards.
- Publish only HTML/CSS/JS projects, not Python problems.

### Serving

- `GET /site/:slug` redirects to `/site/:slug/` so relative links resolve correctly.
- `GET /site/:slug/` serves `index.html`; `GET /site/:slug/<path>` serves that file from the snapshot.
- No sign-in required. Content type from the file extension (`.html`, `.css`, `.js`, `.json`, `.txt`, `.svg`).
- A file not in the snapshot: a plain 404 page.
- An unpublished or unknown slug: a simple "This restaurant is closed" page with status 404.
- Send the security headers described in section 4.
- Absolute URLs inside a site (Cloudinary images, menu data addresses) must keep working. Check that a published page can still fetch its menu data address.

### In the student's project IDE

A small publishing area near the existing project controls:

- Not published yet: **Publish** button.
- Published, no changes since: "Published 2 days ago · **View site** · **Publish again** · **Unpublish**". View site opens the public address in a new tab.
- Published, with changes since: "Published 2 days ago · you've made changes since", plus the same buttons. Detect changes by comparing the hashes of the current files with the snapshot.
- After publishing, show the public address so the student can copy it.

### Teacher controls

On the teacher's existing read-only view of a student's project: the site's status and link, **Unpublish**, and a field to change the slug. No other changes to that view.

## 4. Security: published pages run student JavaScript

Published sites contain students' own HTML and JavaScript, served from the same domain as the app. Without protection, a script on a student's page could act with the visitor's Newborn Swing session. For example, if a teacher opens a student's site, its script could call teacher-only routes as the teacher. Published pages must not be able to do that.

**Required:**

- Every response under `/site/` sends this header, so the page runs in an isolated origin with no access to the app's cookies or authenticated routes:
  - `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox`
  - Do **not** include `allow-same-origin`. That would undo the protection.
- Also send `X-Content-Type-Options: nosniff`.
- The session cookie must be `HttpOnly` and `SameSite=Lax` (or `Strict`). If it isn't, report it rather than changing it, since a change to cookie settings can sign everyone out or affect Google sign-in.
- `/site/` routes must not read or require the session at all.

**Check in testing** that a script on a published page, opened by a signed-in teacher, gets no useful response from a teacher-only route.

**Known side effects:** in a sandboxed page, `localStorage` is unavailable, and fetching another address works only if that address allows any origin. The menu data address should already allow this, since the IDE's sandboxed preview fetches it. Confirm it does.

If you think serving sites from a separate subdomain would be better than the sandbox header, say so in your report, but build the header approach for this milestone.

## 5. Do not touch, and out of scope

**Do not change** these, except for the small additions this brief names:

- The checkpoint card system: cards, the card drawer, the card editor, the ladder editor at `/admin/ladder`, and the card seed data.
- Student progress tracking and the teacher progress grid.
- The menu data feature: the data grid and its public data address.
- The IDE's live preview, `preview-nav.js`, and the console strip.
- How project files are saved. Publishing only reads them.
- The Python problems and the Python runner.
- Google sign-in, sessions and cookie settings (report problems; don't change them).
- Cloudinary image upload.
- Every existing migration file and every existing table (section 1).

**Out of scope for this milestone** (they're later milestones in the Team Projects spec):

- Restaurant listings, the listing form and approval.
- Team projects, branches, pull requests and reviews.
- Folders in the IDE.
- Custom domains or a separate subdomain for sites.

## 6. Acceptance checks and report

**Data safety**

- [ ] The migration contains only `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` for the three new tables.
- [ ] Running the migration twice on a copy of production data causes no error and no change the second time.
- [ ] Row counts of every existing table are identical before and after running the migration on that copy.
- [ ] The down migration drops only the three new tables.
- [ ] Publishing and unpublishing write only to the new tables.

**Publishing and serving**

- [ ] A student publishes a multi-page project; `/site/<slug>/` shows it without sign-in, in a private window.
- [ ] Links between its pages, its stylesheet and its script all work; `/site/<slug>` without the slash redirects.
- [ ] Cloudinary images show, and a page that fetches its menu data address still gets its data.
- [ ] After the student edits a file, the public site is unchanged and the IDE says "you've made changes since". After Publish again, the public site shows the edit.
- [ ] Unpublish shows "This restaurant is closed"; publishing again restores the site.
- [ ] Two projects with the same name get different slugs; a reserved word is never used as a slug.
- [ ] A student can't publish or unpublish another student's project, including by calling the routes directly.
- [ ] The teacher can unpublish any site and change its slug.

**Security**

- [ ] Every `/site/` response has the sandbox Content-Security-Policy header without `allow-same-origin`, and `X-Content-Type-Options: nosniff`.
- [ ] A script on a published page, opened by a signed-in teacher, gets no useful response from a teacher-only route.

**Nothing else broke**

- [ ] Cards, the card drawer, the ladder editor, the progress grid, the menu data grid, the live preview and console, and the Python problems all work as before.

**Report back with:**

1. The migration file.
2. A list of every file changed or added, with one line on what changed.
3. The session cookie settings you found, and whether the menu data address allows any origin.
4. The results of each check above, and anything you couldn't check.
5. Anything you were unsure about, or did differently from this brief, and why.
