# Newborn Swing: Milestone 7 Report (Tasks, Teacher Undo, Viewing Teammates' Branches)

Dec 16, 2026. Written to give the Claude app the context it needs to plan the next brief.

**Status:** done and deployed as Heroku v99 (commit a566b3c, branch `master`). **No database changes:** it uses the existing tables `team_tasks` and `team_projects.settings`. The release step is unchanged. Heroku backup b101 was taken just before the deploy.

## Decisions made before coding (the teacher approved all four)

1. **Where the Undone tag shows:** on the pull request page, the team home's "Team pull requests" list and the teacher's pull request table. The review queue lists only open pull requests, so it doesn't need the tag.
2. **Two small hooks in existing code:**
   - a linked task is marked done inside `approveAndMerge`'s transaction;
   - `removeMember` returns the member's claimed tasks to Open.
3. **Teacher's board:** the teacher's project page has the same task board, with teacher controls. The team home stays members-only.
4. **Assigning and claiming:** the teacher assigns or reassigns tasks rather than claiming them. Any current member can claim, including reviewer-only members.

Other choices:
- Task statuses are `todo`, `claimed` and `done`; `todo` is shown as "Open".
- A done task stays done if its pull request is later undone.
- The undo dialog shows a side-by-side Monaco diff.
- The old text-only teacher branch page stays, with a "View with preview" link added.

## What was built

### Task board
- **Where:** a Tasks section on the team home (between "My pull request" and "Team pull requests") and on the teacher's project page (between Settings and Pull requests). It has Open, Claimed and Done columns.
- **Students** can:
  - add tasks;
  - claim Open tasks;
  - edit their own tasks while they're still Open;
  - unclaim or mark done only their own claimed tasks.
- **The teacher** edits, assigns, reassigns (to current members only), unclaims, marks done, reopens and deletes any task.
- **Limits:** titles up to 100 characters (blank titles are refused), notes up to 1000. Titles and notes are always shown as escaped text.
- **Propose dialog:** a "This finishes task:" menu lists the student's own claimed tasks and preselects the one linked to their latest pull request.
  - The server re-checks that the task is still theirs and still claimed.
  - When that pull request merges, the task moves to Done automatically, and the timeline says "'X' is done: Name's change was merged".
  - A declined pull request leaves the task claimed and linked.
- **Removed members:** removing a member returns their claimed tasks to Open, with a timeline line for each; done tasks stay done. Removed members can read the board but not change it.
- **Timeline events:** task_added, task_claimed, task_assigned, task_unclaimed, task_done (with `auto: true` when set by a merge), task_reopened, task_deleted, task_released.

### Teacher undo of a merged pull request
- **Where:** an Undo button on merged pull request pages (teacher only), and an "Undo this change" link on merge lines in the teacher's timeline.
- **How the change is worked out:**
  - Main "before the merge" is the pull request's base for a fast-forward, or the merge commit's first parent.
  - The undo is a three-way merge with the existing `mergeFiles`: base = main right after the merge, ours = main now, theirs = main before the merge. Later changes to other lines and files are kept.
- **Overlap:** if later changes overlap, the undo is refused with "Later changes overlap this one. Undo can't be done automatically." The dialog lists the files, and nothing is written.
- **Main moved:** if main changed while the dialog was open, the undo is refused and the dialog looks again.
- **What the undo writes:**
  - a new commit on main ("Undo pull request #N: title", author the teacher, one parent); main's head moves to it, and history is never rewritten;
  - a `pr_undone` event.
- **Afterwards:**
  - The pull request stays Merged, with an Undone tag, and it can't be undone twice. To bring the change back, a student proposes it again.
  - Students see "Teacher undid '…'" in "Main has N new changes" and get the undo by pulling.

### Viewing teammates' branches
- **The page:** read-only file tabs and code, with a live preview in the shared sandboxed preview helper. It shows unproposed edits.
- **Address:** `/team/:id/members/:userId/branch`. Anyone not allowed gets 404, and your own id redirects to your own branch.
- **Who can view:**
  - the teacher and reviewers, always;
  - other current members, only when the teacher turns on "teammates can view each other's branches" on the project page (it's off by default);
  - removed members can't view other branches, and only the teacher can view a removed member's branch.
- **Links:** View branch links next to teammates in the team home's Members list, and "View with preview" in the teacher's members table.

## Files
- **New:**
  - `lib/team/tasks.js`, `lib/team/undo.js`, `lib/team/view.js`;
  - `views/partials/team-tasks.ejs`, `views/team-branch-view.ejs`;
  - `test/team-tasks.test.js`, `test/team-undo.test.js`.
- **Changed:**
  - `lib/team/branch.js`, `lib/team/pull.js`, `lib/team/review.js`, `lib/team/setup.js`, `lib/team/index.js`;
  - `routes/team.js`, `routes/adminTeams.js`;
  - `views/team-home.ejs`, `views/admin-team.ejs`, `views/team-pr.ejs`, `views/web-ide.ejs`, `views/partials/team-nav.ejs`;
  - `public/js/team-branch.js`.
- **Not changed** (per the brief's "do not change" list):
  - the merge, pull and conflict logic, except that undo commits now count as new changes;
  - review decisions;
  - the personal IDE, the preview helper, database tables, publishing, cards and the ladder, progress tracking, the Python runner and sign-in.

## Testing
- **Automated:** all 94 tests pass (79 earlier, 15 new). They run on the local database with their own tagged users and projects, which are deleted afterwards. Production data was never touched.
- **What the new tests cover:**
  - task permissions for students, reviewers, the teacher and outsiders;
  - linking a task from Propose, auto-done on merge, staying claimed after a decline, and release on removal;
  - escaped titles and notes;
  - undo after a fast-forward and after a merge commit;
  - the overlap refusal, checked to leave the database unchanged, and the main-moved refusal;
  - undo commits in "new changes" and pulling them in;
  - undo refusals for students, open pull requests and ones already undone;
  - every branch-view access rule.
- **Browser:** the main flows were checked on a temporary local server, which deleted its own records afterwards.
  - One fix came out of it: the undo diff collapsed to one column in the dialog, so it now always shows side by side.
- **By hand:** the teacher tested on localhost before the deploy.

## Things a later brief might take up
- Undoing an undo. Today the change has to be proposed again.
- A "View branch" link inside the IDE. Today the links are only on the team home and the teacher's project page.
- Only reviewers and the teacher can approve or decline pull requests; other students can only comment. This is the existing milestone 5 rule, and it came up during testing.
