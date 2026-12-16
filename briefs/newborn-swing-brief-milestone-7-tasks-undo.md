# Newborn Swing Brief: Milestone 7, Task Board, Undo, and Viewing Teammates' Branches

Dec 16, 2026

Three additions to team projects:

1. **A task board** on the team home, so builders in different class periods can see what needs doing and claim a task before starting it.
2. **Undo**, for the teacher: reverse a merged pull request by creating a new commit on main, so a bad merge can be fixed in one step.
3. **Viewing teammates' branches**, read-only, when the teacher turns it on for a project.

This builds on milestones 3 to 6. Build only what this brief describes.

**This milestone should need no database changes.** `team_tasks` and `team_projects.settings` already exist. If you find you need a migration, stop and explain why before going further.

**Testing rule:** test scripts may only create and delete records they created themselves. They must never modify or delete existing records, locally or anywhere else. Production has real team projects and student work; leave them alone.

## 1. Read first, then report before writing code

**Read:**

- `lib/team/`: `review.js` (merging, `mergePreview`, decisions and their `team_events`), `pull.js` (the new-changes count and list), `branch.js` (propose, timeline wording), `merge.js` and `store.js`.
- `routes/team.js`, `routes/adminTeams.js`, `views/team-home.ejs`, `views/admin-team.ejs`, `views/team-pr.ejs`, and the Propose dialog in `public/js/team-branch.js`.
- The `team_tasks` table and how `team_projects.settings` is read.

**Then report, and wait for my go-ahead before writing code:**

1. The files you plan to change or add.
2. How you'll find "main's state before the merge" for undo, for both a fast-forward and a merge commit (section 3).
3. How the new-changes count and list will include undo commits (section 3).
4. Anything in this brief that conflicts with the code.

## 2. The task board

On the team home, below My pull request: tasks grouped as **Open**, **Claimed** and **Done**, newest first within each group.

**Each task shows** its title, its notes (if any), who claimed it, and for a finished task the pull request that finished it, as a link.

**Who can do what**

| Action | Any current member | Teacher |
| --- | --- | --- |
| Add a task (title up to 100 characters, notes up to 1,000) | Yes | Yes |
| Edit a task's title and notes | Only tasks they added, while still open | Any |
| Claim an open task | Yes | Yes, or assign it to a member |
| Unclaim a task | Only their own | Any |
| Mark a task done | Only their own claimed task | Any |
| Reopen a done task | No | Yes |
| Delete a task | No | Yes |

- A student can claim more than one task.
- When a member is removed from the team, their claimed tasks go back to **Open**, with a timeline line.
- Removed members can't change tasks.

**Linking a task to a pull request**

- The Propose dialog gets an optional **"This finishes task:"** dropdown of the student's own claimed tasks.
- Choosing one sets the task's `pr_id` to the pull request the proposal creates or updates.
- When that pull request is **merged**, the task is marked done automatically, with a timeline line.
- If the pull request is declined, the task stays claimed and keeps its link, so the student can propose again.

**Timeline:** add plain-words lines for adding, claiming, unclaiming, finishing, reopening and deleting tasks ("Maya claimed 'Filter by cuisine'"). Students see "Teacher" for the teacher, as before.

## 3. Undo (teacher only)

On the pull request page of a **merged** pull request, and next to its line on the teacher's project page timeline: **Undo this change**.

**What "undo" means:** take back exactly what that pull request changed in main, keeping everything merged since.

- **Before:** main's files just before the merge. For a merge commit, that's its first parent. For a fast-forward, that's the pull request's `base_commit_id` (the merge only happened because main's head equaled it). Report how you'll find this.
- **After:** main's files right after the merge (the `merged_commit_id`).
- Run `mergeFiles(base = after, ours = main's current head, theirs = before)`.

**When the teacher clicks Undo:**

1. A confirmation dialog shows a side-by-side diff of what the undo will change in main's current files, or, if it would conflict, says so and names the conflicting files.
2. **Conflict:** the undo is refused with "Later changes overlap this one. Undo can't be done automatically," and the file names. **Nothing is written.** The rule from milestones 5 and 6 still holds: a result with conflicts is never committed.
3. **No conflict:** in one transaction, with main's branch row locked and a check that main's head is the one the dialog showed:
   - create a commit on main with the undone files, parent `[main head]`, author the teacher, message "Undo pull request #<id>: <title>";
   - move main's head and pushed pointers to it;
   - record a `team_events` row (`pr_undone`) with the undo commit id;
   - the pull request keeps status `merged`, but its page and the queue show an **Undone** tag.
4. Undo never changes anyone's working files directly.

**Undo and the "Main has new changes" banner:** milestone 6 counts merged pull requests that aren't in the branch's history. An undo commit isn't a pull request, so it must also be counted: N includes every undo commit not in the branch's history, listed as "Teacher undid '<title>'". After pulling, a student's branch loses the undone change like any other change from main. That includes the author's own branch.

**Not in scope:** undoing an undo, or undoing a pull request that's already been undone. Hide the button in both cases.

## 4. Viewing teammates' branches

- On the teacher's project page, a setting: **"Teammates can view each other's branches"** (stored in `team_projects.settings` as `teammate_view`, default off).
- **When it's on,** the team home's member list has a **View branch** link next to each member. It opens a read-only page with that branch's working files and a preview through the shared sandboxed preview helper.
- **Reviewers and the teacher can always view any branch,** whatever the setting.
- **When it's off,** contributors who aren't reviewers get 404 for other members' branch pages.
- No one can edit, pull or propose on another member's branch from this page.

## 5. Security

- Every route checks membership and role on the server, as in the table above. Undo is teacher-only.
- Branch views use the shared sandboxed preview helper.
- Task titles and notes are shown as escaped text.

## 6. Do not touch, and out of scope

**Do not change:**

- `mergeFiles`, the merge, pull and conflict logic, except for including undo commits in the new-changes count and list.
- How review decisions and the head checks work.
- The personal-project IDE's behavior.
- The shared sandboxed preview helper and `preview-doc.js`.
- The database tables.
- Site publishing, listings and the data addresses.
- The checkpoint card system, card editor, ladder editor and card seed data.
- Student progress tracking and the teacher progress grid.
- The menu data feature, the Python problems and the Python runner.
- Google sign-in, sessions and cookie settings.

**Out of scope (milestone 8):** publishing the Restaurant Row page, the contributions view, and archiving a project.

## 7. Acceptance checks and report

**Task board**

- [ ] A member adds a task; it appears under Open for every member.
- [ ] A member claims it; teammates see who has it. They unclaim it; it's open again.
- [ ] A student can't edit, unclaim or finish another student's task, or delete any task, through the page or the routes.
- [ ] The teacher can edit, assign, unclaim, reopen and delete any task.
- [ ] A task linked in the Propose dialog is marked done automatically when that pull request merges, and stays claimed if it's declined.
- [ ] Removing a member returns their claimed tasks to Open.
- [ ] A task titled `<script>alert(1)</script>` shows as text.

**Undo**

- [ ] Undoing a fast-forwarded pull request restores main's files to what they were before it, with later unrelated changes kept.
- [ ] Undoing a merge-commit pull request does the same.
- [ ] Undoing a change that later changes overlap is refused, names the files, and changes nothing: main's head, every branch and every working file are identical afterwards.
- [ ] If main moves while the undo dialog is open, the undo is refused and the dialog reloads.
- [ ] After an undo, every branch shows it in "Main has new changes", and pulling brings it in.
- [ ] Undo is refused for students, for an already-undone pull request, and for one that isn't merged.

**Teammates' branches**

- [ ] With the setting off, a contributor gets 404 on another member's branch page; a reviewer and the teacher can view it.
- [ ] With it on, any current member can view any member's branch read-only, with a sandboxed preview.

**Nothing else broke**

- [ ] Propose, review, merge, pull and conflicts work as in milestones 4 to 6.
- [ ] A personal project works as before: cards, Menu data, publishing, List my restaurant, autosave, preview and console.
- [ ] Listings, the data addresses, the ladder editor, the progress grid and the Python problems work as before.

**Report back with:**

1. A list of every file changed or added, with one line on what changed.
2. How you found the "before" state for undo, and how undo commits enter the new-changes count.
3. The results of each check above, and anything you couldn't check.
4. Anything you were unsure about, or did differently from this brief, and why.
