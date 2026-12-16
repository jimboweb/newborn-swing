# Report: Milestone 7, Tasks, Undo and Viewing Teammates' Branches

Dec 16, 2026

Teams now have a task board, the teacher can undo a merged pull request, and teammates' branches can be viewed read-only with a live preview. **No database changes:** `team_tasks` and `team_projects.settings` already existed.

Before coding I raised four points, and you approved my recommendation on each:

1. **The Undone tag** shows on the pull request page, the team home's "Team pull requests" list and the teacher's pull request table. The review queue lists only open pull requests, so it never needs the tag.
2. **Two small hooks** in existing code: a linked task is marked done inside `approveAndMerge`'s transaction, and `removeMember` returns the member's claimed tasks to Open.
3. **The teacher's project page has the same task board,** with teacher controls. The team home stays members-only.
4. **The teacher assigns or reassigns tasks instead of claiming them.** Any current member, including reviewer-only members, can claim.

Other decisions:
- Task statuses are `todo`, `claimed` and `done`; `todo` is shown as **Open**.
- The undo dialog shows a side-by-side Monaco diff.
- A done task stays done if its pull request is later undone.
- View branch links appear only for other current members. Your own link opens your own branch.

## 1. Files changed or added

| File | What changed |
| --- | --- |
| `lib/team/tasks.js` (new) | The task board: listing, permissions, add, edit, claim, assign, unclaim, done, reopen and delete, each with a timeline event. Also `finishTasksForPr`, which marks the linked task done when a pull request merges. |
| `lib/team/undo.js` (new) | Undo of a merged pull request: finds main as it was before the merge, computes the result, previews it without writing, and commits it. Also reports which pull requests are undone. |
| `lib/team/view.js` (new) | The "teammates can view each other's branches" setting, who may view a branch, and reading a branch's working files for the view. |
| `lib/team/review.js` | One line: `approveAndMerge` calls `finishTasksForPr` inside its transaction, after the merge. |
| `lib/team/setup.js` | `removeMember` returns the member's claimed tasks to Open, with a timeline line for each. Done tasks stay done. |
| `lib/team/branch.js` | Propose takes an optional task and links it to the pull request, after checking it's still the student's own claimed task. Timeline lines for the new events. |
| `lib/team/pull.js` | "Main has new changes" also lists undo commits ("Teacher undid '…'"), in time order with the merged pull requests. The merge, pull and conflict logic is unchanged. |
| `routes/team.js` | Task routes, the undo preview and confirm routes (teacher only), and the teammate branch view. The team home, Propose and pull request page pass the new data. |
| `routes/adminTeams.js` | The teacher's project page gets Settings (the teammate-view checkbox), the task board with Assign menus, Undone tags and Undo links. New `POST /admin/teams/:id/settings`. |
| `views/partials/team-tasks.ejs` (new) | The board: Open, Claimed and Done columns, an add form, and the buttons each viewer is allowed. Titles and notes are escaped text. |
| `views/team-branch-view.ejs` (new) | A teammate's branch: file tabs, read-only code and a sandboxed live preview (the shared preview helper). Nothing on it can change the branch. |
| `views/team-home.ejs` | The Tasks section, View branch links, and the Undone tag. |
| `views/admin-team.ejs` | Settings and Tasks sections, a "View with preview" link per member, the Undone tag, Undo links on merge lines of the timeline, and the new timeline lines. |
| `views/team-pr.ejs` | The Undone tag and note, the teacher's Undo button, and the undo dialog. |
| `views/web-ide.ejs`, `public/js/team-branch.js` | Team mode only: "This finishes task:" in the Propose dialog, listing the student's claimed tasks and preselecting the one linked to their latest pull request. Undo entries in the new-changes list show no author. |
| `views/partials/team-nav.ejs` | The `.tag-undone` style. |
| `test/team-tasks.test.js`, `test/team-undo.test.js` (new) | 15 tests for this milestone. |

## 2. How undo works

- **Before the merge:**
  - For a fast-forward (`merged_commit_id` equals the pull request's head), main before the merge is the pull request's base.
  - For a merge commit, it is the merge commit's first parent.
- **The undo** is a three-way merge using the existing `mergeFiles`: base = main right after the merge, "ours" = main now, "theirs" = main before the merge. Later changes to other lines and files are kept.
- **If later changes overlap,** the undo is refused with "Later changes overlap this one. Undo can't be done automatically." The dialog lists the files. Nothing is written.
- **Otherwise** a new commit is made on main: message "Undo pull request #N: title", author the teacher, one parent (main's head). Main's head moves to it, and a `pr_undone` event is recorded. History is never rewritten, and the pull request stays Merged, with an Undone tag.
- **Main moving while the dialog is open:** the confirm sends the main head the dialog showed. If main moved, the undo is refused and the dialog looks again.
- **Students' branches:** the undo appears in "Main has N new changes" as "Teacher undid '…'", and pulling brings it in, as with any other change.

## 3. Acceptance checks

All 94 tests pass: 79 from before plus 15 new ones. They run against the local database, creating their own users and projects and deleting them afterwards. Checks marked (browser) were also done by hand in Chrome on a temporary local server. That server also used only its own records and deleted them when it stopped.

**Tasks**

- [x] A member adds a task, and every member sees it under Open. (browser)
- [x] Claim and unclaim. Someone else can't claim a claimed task. A student can hold several tasks, and a reviewer-only member can claim. (browser: add and claim)
- [x] Students can't edit someone else's task, unclaim or finish another student's task, reopen, assign, or delete. Outsiders get 404.
- [x] The teacher edits, assigns and reassigns (only to current members), unclaims, marks done, reopens and deletes. The teacher's page has the board with Assign menus. (browser)
- [x] **Propose links a task:** the dropdown lists only the student's own claimed tasks (browser). Linking another student's task is refused, and nothing is proposed.
- [x] **Merging marks the linked task done** with "'X' is done: Name's change was merged". The board shows "finished by pull request #N". (browser)
- [x] **A declined pull request leaves its task claimed** and still linked, and the next Propose preselects it.
- [x] **Removing a member** returns their claimed tasks to Open, and done tasks stay done. A removed member can still read the board but change nothing.
- [x] **A `<script>` title and an `<img onerror>` note show as text** on the team home and the teacher's page. (browser)
- [x] Title limit 100 characters, notes 1000; a blank title is refused.

**Undo**

- [x] **Undo of a fast-forward** restores the file and keeps a later, unrelated change. The new commit's parent, author and message are checked. (browser: the dialog's diff, then confirm)
- [x] **Undo of a merge-commit pull request** keeps changes made before and after it.
- [x] **Overlapping later changes:** refused, the dialog names the files, and nothing changes: every branch pointer, working file, commit, event and pull request was compared before and after.
- [x] **Main moved while the dialog was open:** refused with reload, and nothing changes. Looking again works.
- [x] **Students see the undo in "Main has new changes",** including the author and a branch that never pulled the original merge. Pulling brings the undo in. (browser: shown with no author name)
- [x] **The Undone tag** shows on the pull request page, team home and teacher page. The Undo button and link disappear once undone. (browser)
- [x] **Refusals:** students and reviewers get 403, and see no Undo button. A pull request that isn't merged, or is already undone, gets 409. An unknown one gets 404.

**Viewing teammates' branches**

- [x] **Setting off (the default):** a contributor gets 404 and sees no View branch links. Reviewers and the teacher can view.
- [x] **Setting on:** every current member can view. Only the teacher can change it.
- [x] Your own link goes to your own branch. A removed member can't view others, and only the teacher can view a removed member's branch.
- [x] **The page** uses the sandboxed preview helper (no `allow-same-origin`), inlines file contents with every `<` escaped, and has nothing that writes to the branch. Unproposed edits show. (browser)

## 4. Notes

- **Main's "pushed" pointer moves with the undo,** as it does after a merge.
- **A pull request can't be undone twice.** To bring an undone change back, the student proposes it again.
- **Undo of an older pull request** works as long as later changes don't overlap it.
- **Not done:** the brief didn't ask for undoing an undo, or a "View branch" link inside the IDE.

## 5. Deploying

No migration is needed, so the release step is unchanged.
