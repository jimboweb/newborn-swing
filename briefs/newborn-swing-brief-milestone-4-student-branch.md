# Newborn Swing Brief: Milestone 4, Student Branches and Propose Change

Dec 14, 2026

Students on a team project can open their own branch in the IDE, edit it, and click **Propose change** to send their work for review. Proposing creates a commit and opens a pull request (or updates their open one). The teacher can see pull requests but can't approve them yet: reviewing and merging is milestone 5, and pulling teammates' changes is milestone 6.

This builds on milestone 3's tables and `lib/team/` module. Build only what this brief describes.

**This milestone should need no database changes.** Every team table already exists. If you find you need a migration, stop and explain why before going further.

**Testing rule:** test scripts may only create and delete records they created themselves. They must never modify or delete existing records, locally or anywhere else. Production now has at least one real team project and listing; leave them alone.

## 1. Read first, then report before writing code

**Read:**

- The existing project IDE: how it loads files, autosaves, creates, renames and deletes files, and which parts are specific to a student's personal project (the card drawer, the Menu data button, the publish bar, List my restaurant).
- The shared sandboxed preview helper and the console strip.
- `lib/team/`: `createCommit`, `readCommitFiles`, `diffFiles`, the path rules and limits, and the setup functions.
- The milestone 3 teacher pages, and how the student dashboard decides what links to show.
- How the publish bar saves pending autosaves before publishing.

**Then report, and wait for my go-ahead before writing code:**

1. How you'll reuse the IDE for a team branch **without changing how the personal-project IDE behaves**. Say which parts you'll share, which you'll leave out of the team IDE, and how you'll keep them apart (for example a mode flag, or a separate view that shares components).
2. The files you plan to change or add.
3. Anything in this brief that conflicts with the code.

## 2. What students see

### A Team projects link

On the student dashboard, a **Team projects** link appears only if the student is a current member (not removed) of at least one team project.

### Team project home: `/team/:id`

For members only:

- The project's title, and its members with their roles.
- **Main**, the team's shared version: its files, read-only, with a preview using the shared sandboxed preview helper.
- A **Go to my branch** button.
- **My pull request:** its status (Open, Changes requested, Merged, Declined), message, and when it was last updated. "No pull request yet" if there isn't one.
- The activity timeline from `team_events`, newest first, in plain words: "Maya proposed a change", "Teacher added Dev to the team".

### My branch: `/team/:id/branch`

The project IDE, working on the student's `working_files`:

- The file list, Monaco editor, live preview (shared sandboxed preview helper) and console strip, behaving as they do in a personal project.
- Autosave writes to `working_files`. Creating, renaming and deleting files follow milestone 3's path rules and limits (single plain file names, 50 files, 200,000 characters).
- **Left out** of the team IDE: the card drawer, the Menu data button, the publish bar and List my restaurant. Those belong to the student's personal project.
- A **team banner** across the top:
  - "My branch · 2 files changed · **Propose change**". The button is disabled when nothing has changed since the branch's last commit.
  - "Pull request open: waiting for review" while a pull request is open.
  - Hint text under the button, for the git words: "commit + push + pull request".
- A **dot** next to each file that differs from the branch's last commit (added, changed or deleted). Deleted files are listed with a strike-through so the student can see what they removed.
- If the branch is read-only (the student was removed from the team), the IDE opens read-only with a note explaining why, and nothing can be edited or proposed.

### Propose change

1. The student clicks **Propose change**. Pending autosaves are saved first, as the publish bar does.
2. A dialog shows every changed file with a side-by-side diff (a Monaco diff editor, using `diffFiles`), and a required message box: "What did you change, and why?" The message must be at least 10 characters.
3. On submit, the server, in one transaction:
   - checks the student is a current contributor on this project and the branch is theirs and editable;
   - checks there are changes compared with the branch's head commit (refuse with a clear message if not);
   - creates a commit with `createCommit`: the branch's working files, the student as author, the message, and parent `[branch head]`;
   - moves the branch's `head_commit_id` **and** `pushed_commit_id` to the new commit (stage 1: they always move together);
   - if the branch has a pull request with status `open` or `changes_requested`, updates it: new `head_commit_id`, status back to `open`, `updated_at` now. Otherwise it creates one: `base_commit_id` = the branch's `base_commit_id`, `head_commit_id` = the new commit, the message, status `open`;
   - records a `team_events` row.
4. The banner changes to "Pull request open: waiting for review".

There is never more than one pull request with status `open` or `changes_requested` per branch. Enforce it on the server, not just in the UI.

The test gate is HTML-only in this milestone: there are no tests to run, so proposing always passes. Keep the place where a gate would run, so milestone work on Python can add one.

## 3. What the teacher sees

On the milestone 3 project page, add a **Pull requests** section:

- Each pull request: author, status, message, the commit messages added since it opened, files changed, and when it was last updated.
- Opening one shows a read-only side-by-side diff of its changes compared with its `base_commit_id`.
- **No approve, decline or merge yet.** That's milestone 5. Label the section so it's clear review comes later.

## 4. Rules for later milestones to keep in mind

- Nothing in this milestone merges anything or moves main's head.
- When merging arrives in milestones 5 and 6: **a merge result with any conflict is never committed or written to anyone's files.** Milestone 3's `mergeFiles` leaves conflicted paths out of its merged files, so writing that result directly would delete those files. Don't add any code in this milestone that saves a merge result.

## 5. Security

- Every `/team/` route checks on the server that the user is a current member of that project. Non-members get 404.
- A student can edit and propose only on their own branch. Calling the routes with another student's branch fails.
- Removed members can open their branch read-only but can't save or propose.
- Every preview of team files, including main's on the team home page, uses the shared sandboxed preview helper. No team page renders student HTML any other way.
- Titles, file names, messages and names are shown as escaped text.

## 6. Do not touch, and out of scope

**Do not change:**

- **The personal-project IDE's behavior.** Students' own projects must look and work exactly as before: the card drawer, Menu data, the publish bar, List my restaurant, autosave, preview and console.
- The shared sandboxed preview helper (use it; don't change it).
- `lib/team/merge.js` and the database tables.
- Site publishing, listings and the data addresses.
- The checkpoint card system, card editor, ladder editor and card seed data.
- Student progress tracking and the teacher progress grid.
- The menu data feature.
- The Python problems and the Python runner.
- Google sign-in, sessions and cookie settings.

**Out of scope** (later milestones):

- Approving, declining, merging and comment threads (milestone 5).
- Pull, "Main has new changes", and the conflict screen (milestone 6).
- Viewing teammates' branches, the task board (milestone 7).
- Python team projects and the test gate.

## 7. Acceptance checks and report

**Student branch**

- [ ] The Team projects link shows only for current members.
- [ ] The team home shows members, roles, main's files with a sandboxed preview, my pull request and the timeline.
- [ ] The branch IDE edits, autosaves, creates, renames and deletes files within the limits, with the preview and console working.
- [ ] The card drawer, Menu data, the publish bar and List my restaurant don't appear in the team IDE.
- [ ] Changed-file dots match the differences from the branch's head commit, including a deleted file.

**Propose change**

- [ ] Propose is disabled with no changes, and the server refuses a proposal with no changes.
- [ ] A first proposal creates one commit and one open pull request, and moves both head and pushed pointers.
- [ ] Editing and proposing again adds a commit to the same pull request; there is still only one open pull request for that branch.
- [ ] Edits typed in the last few seconds before Propose are included.
- [ ] Main's files and main's head are unchanged after any proposal.

**Teacher**

- [ ] The project page lists pull requests with their commit messages and a read-only diff.

**Security**

- [ ] A non-member gets 404 on every route for that project, including by calling them directly.
- [ ] A student can't save to or propose on another student's branch.
- [ ] A removed member's branch opens read-only and refuses saves and proposals.
- [ ] A project file containing a script that calls a teacher route does nothing harmful in any team preview.

**Nothing else broke**

- [ ] A personal project works exactly as before: cards, Menu data, publishing, List my restaurant, autosave, preview and console.
- [ ] Listings, the data addresses, the ladder editor, the progress grid and the Python problems work as before.

**Report back with:**

1. A list of every file changed or added, with one line on what changed.
2. How the team IDE and the personal IDE share code, and how you kept the personal IDE unchanged.
3. The results of each check above, and anything you couldn't check.
4. Anything you were unsure about, or did differently from this brief, and why.
