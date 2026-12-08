# Newborn Swing Brief: Milestone 2, Restaurant Listings

Dec 8, 2026

Students can list their published restaurant in a directory by filling in a form. The teacher defines the form's fields and approves every listing. Approved listings are served as public JSON at a data address, which the Restaurant Row page will fetch in a later milestone. A fixed practice data address serves made-up restaurants for the R branch lesson cards.

This builds on milestone 1 (site publishing). Build only what this brief describes. **The existing data in the production database must not be lost or changed.**

## 1. Protecting existing data (read this first)

The same rules as milestone 1. They apply to every table that existed before this milestone, **including the milestone 1 tables** (`blobs`, `published_sites`, `published_site_files`).

1. **Additive only.** The migration may create new tables and indexes, and insert seed rows into the new tables. Nothing else.
   - No `DROP`, `TRUNCATE`, `DELETE`, `UPDATE` or `ALTER TABLE` on any existing table.
   - New tables may have foreign keys to existing tables. `ON DELETE` behavior may affect only rows in the new tables, never rows in existing tables.
2. **Never edit an existing migration file,** including milestone 1's. Add one new migration file.
3. **Safe to run twice:** `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, and seed inserts with `ON CONFLICT DO NOTHING`.
4. **A down migration that only drops the new tables.**
5. **If you believe an existing table must change, stop,** explain why, and wait for approval.

**Before deploying (I'll do these myself):** take a backup with `heroku pg:backups:capture --app newborn-swing`, record row counts with the table-counts script from milestone 1, test the migration on a copy of production data, and compare row counts after deploying.

## 2. Read first, then report before writing code

**Read:**

- The milestone 1 code: the `published_sites` tables, how a site's public address is built, and the publishing controls in the project IDE.
- The existing Cloudinary image upload, which the listing form reuses.
- The menu data address route and its headers, as the model for the listings data address.
- The admin pages and how teacher-only routes are protected.
- How EJS views output user-entered text (escaped `<%=` vs. unescaped `<%-`).

**Then report, and wait for my go-ahead before writing code:**

1. The migration you plan to add, including the practice seed data.
2. The files you plan to change or add.
3. Where the List my restaurant controls and the admin pages will go.
4. Anything in this brief that conflicts with the code.

## 3. What to build

### Concepts

- A **directory** is a set of listings with its own fields and its own data address. Restaurant Row is one directory. The **practice directory** is another, with fixed made-up restaurants for the lesson cards.
- A **listing** is one student's entry in a directory, linked to their published project.
- **Fields** are the questions on the listing form. They belong to a directory.

Directories are separate from team projects on purpose. A later milestone will connect the Restaurant Row team project to its directory.

### New tables

| Table | Columns | Notes |
| --- | --- | --- |
| `listing_directories` | id, name, public_slug (unique), is_practice (bool), created_at | Restaurant Row and the practice directory |
| `listing_fields` | id, directory_id, position, key, label, type, choices (text[]), required (bool), help, created_at | type: `text`, `long_text`, `image`, `choice`. Unique (directory_id, key). The key can't be changed after the field is created |
| `listings` | id, directory_id, user_id, project_id, status, values (jsonb), approved_values (jsonb), first_approved_at, approved_at, submitted_at, decline_note, decided_by, hidden (bool), created_at, updated_at | status: `draft`, `pending`, `approved`, `declined`. Unique (directory_id, project_id). `user_id` and `project_id` are null for practice listings |

- `values` is the latest draft or submitted version. `approved_values` is the version the public sees. They differ while an edit to an approved listing is waiting for approval.
- `first_approved_at` sets the order in the data address, so editing a listing doesn't move it.

### Listing fields (teacher)

On a **Listing fields** admin page for each directory:

- Add, edit, reorder and remove fields. Each has a key (letters, digits and underscores, e.g. `cuisine`), a label shown on the form, a type, whether it's required, a line of help text, and for `choice` fields the list of choices.
- The key can't be edited once the field exists, because pages depend on it. Only the label, help, required and choices can change.
- Removing a field asks for confirmation, warning that pages using it may break. Students' saved values for that key stay in `values` and `approved_values`; they just stop appearing in the form and the data address.
- Adding a field leaves it empty on existing listings. Students see it marked as missing on their form.

### List my restaurant (student)

A **List my restaurant** control in the student's project IDE, next to the milestone 1 publishing controls.

1. If the project's site isn't published, it says so and points to Publish.
2. The form is built from the directory's fields. Image fields use the existing Cloudinary upload and show the uploaded picture. Choice fields are a dropdown.
3. **Save draft** keeps the values without submitting. **Submit for approval** checks required fields and sets status to `pending`.
4. The student sees their status: Draft, Waiting for approval, Approved ("Your restaurant is listed"), or Declined with the teacher's note.
5. Editing and submitting an approved listing creates a new pending version. The form says: "Your approved listing stays up until your teacher approves the new version."
6. If there is more than one non-practice directory, the form asks which one. There will normally be one.

Validation: `text` at most 100 characters; `long_text` at most 500; `image` must be a URL from the existing Cloudinary upload; `choice` must be one of the field's choices.

### Approving listings (teacher)

A **Listings** admin page for each directory:

- **Pending queue** at the top, oldest submission first. Each entry shows the listing as a preview card (thumbnail, name and other fields), a link to the student's published site, and, for an edit to an approved listing, which fields changed.
- **Approve:** copies `values` to `approved_values`, sets `approved_at` (and `first_approved_at` if empty), status `approved`.
- **Decline:** requires a note. Sets status `declined`. Any previously approved version stays live.
- **Hide / Show:** for any listing, removes it from or returns it to the data address without changing its status.
- Below the queue, a list of all listings with their status, filterable by status.
- A form to create a directory (name and public slug). I'll create Restaurant Row with it.

### The listings data address

`GET /listings/<public_slug>.json`

- Returns a JSON array with one object per listing where `approved_values` is not null, `hidden` is false, and the project's site is currently published.
- Each object has `id`, `url` (the absolute public address of the student's published site), and every **current** field by key, taken from `approved_values`. A missing or empty field is **omitted**, not sent as `null` or `""`. The lesson cards teach students to handle missing fields this way.
- Ordered by `first_approved_at`, oldest first.
- No sign-in, and the route must not read the session.
- Headers: `Access-Control-Allow-Origin: *` (published sites and the IDE preview are sandboxed, so their fetches come from an opaque origin), `Content-Type: application/json`, and `Cache-Control: no-store` so new approvals appear right away.
- An unknown slug returns 404 with an empty JSON array.

### The practice directory and practice address

`GET /listings/practice.json` serves the practice directory in exactly the same format.

- Seed it in the migration: the directory (public slug `practice`, `is_practice` true), its fields (`name` text, `thumbnail` image, `description` long text, `cuisine` choice), and **eight made-up restaurants**.
- Practice listings are stored as approved, with no `user_id` or `project_id`, and don't need a published site. Their `url` is stored as a value and points to a placeholder such as `https://example.com/<restaurant>`.
- The seed data must include:
  - at least two restaurants in each of two cuisines, spelled exactly `Italian` and `Mexican`;
  - one restaurant with no `description`;
  - one restaurant with no `thumbnail`;
  - one restaurant whose name contains an apostrophe, such as `Luigi's`.
- Thumbnails can be left empty in the seed except where noted; I'll add pictures using the practice directory's admin page. On that page the teacher edits practice listings directly, without the approval queue.

## 4. Security

- **Escape everything students type.** Listing values appear in the admin pages and the student form. Output them with escaped EJS (`<%=`), never `<%-`, and never insert them into the page as HTML from JavaScript. A listing containing `<script>` must show as plain text.
- Only a project's owner can create or edit its listing, and only the teacher can approve, decline, hide, edit fields or create directories. Check this on the server for every route, not just by hiding buttons.
- The data address exposes only `id`, `url` and the approved field values. Never student names, emails, user ids, project ids, decline notes or unapproved values.

## 5. Do not touch, and out of scope

**Do not change** these, except for the small additions this brief names:

- Milestone 1 publishing, except to read whether a site is published and to place the List my restaurant control next to it.
- The checkpoint card system, card editor, ladder editor and card seed data.
- Student progress tracking and the teacher progress grid.
- The menu data feature and its data address.
- The IDE's live preview, `preview-nav.js`, and the console strip.
- How project files are saved.
- The Python problems and the Python runner.
- Google sign-in, sessions and cookie settings.
- Cloudinary upload itself (reuse it; don't change it).
- Every existing migration file and every existing table.

**Out of scope** (later milestones):

- The Restaurant Row page itself, team projects, branches, pull requests and reviews.
- Sample listings.
- Email or other notifications.

## 6. Acceptance checks and report

**Data safety**

- [ ] The migration only creates the three new tables and their indexes, and inserts the practice seed rows.
- [ ] Running it twice causes no error and no duplicate seed rows.
- [ ] Row counts of every pre-existing table, including the milestone 1 tables, are identical before and after on a copy of production data.
- [ ] The down migration drops only the three new tables.

**Fields and form**

- [ ] The teacher creates a directory and adds four fields; a student's form shows exactly those fields with their labels and help text.
- [ ] A field's key can't be edited after it's created.
- [ ] Adding a field shows it as missing on existing listings' forms.
- [ ] A student with an unpublished site can't submit a listing.
- [ ] Required fields, length limits, image URLs and choices are enforced on the server.

**Approval**

- [ ] A submitted listing doesn't appear in the data address until approved.
- [ ] A declined listing shows the teacher's note to its owner.
- [ ] Editing an approved listing keeps the approved version in the data address until the new version is approved, and its position in the list doesn't change.
- [ ] Hiding a listing removes it from the data address; showing it returns it.
- [ ] Unpublishing the student's site removes the listing from the data address; publishing again returns it.

**Data address**

- [ ] The JSON has `id`, `url` and current fields only, with missing fields omitted.
- [ ] A page in the IDE preview and a published page can both fetch it.
- [ ] Response headers include `Access-Control-Allow-Origin: *` and `Cache-Control: no-store`.
- [ ] It contains no names, emails, user or project ids, notes or unapproved values.

**Practice address**

- [ ] `/listings/practice.json` returns eight restaurants, with the required cuisines, the missing description, the missing thumbnail and the apostrophe.
- [ ] The teacher can edit practice listings and add thumbnails from the admin page.

**Security**

- [ ] A listing whose name is `<script>alert(1)</script>` shows as plain text in the admin queue and the student form.
- [ ] A student can't edit another student's listing or call any teacher route, including by calling the routes directly.

**Nothing else broke**

- [ ] Publishing, cards, the card drawer, the ladder editor, the progress grid, the menu data grid, the live preview and console, and the Python problems all work as before.

**Report back with:**

1. The migration file.
2. A list of every file changed or added, with one line on what changed.
3. The results of each check above, and anything you couldn't check.
4. Anything you were unsure about, or did differently from this brief, and why.
