# Report: Milestone 6, Pull and Conflicts

Dec 14, 2026

Students can now pull main into their branch. When their work overlaps main's changes, a conflict screen takes them through each conflict one at a time, with no `<<<<<<<` markers. A pull request blocked by "Needs pull by author" can then be pulled, proposed again and merged. No database changes.

Before coding I raised three points, and you approved my recommendation on each:

1. **After a pull, only the student's own work counts as "changed".** A file that matches main's version from the pull came from main, so it gets no dot and isn't listed in the Propose dialog. The dialog compares with main's version, which is the diff the reviewer sees.
2. **Conflicts are counted per region:** "Conflict 1 of 3" counts each conflicting spot, not each file.
3. **No separate merge commit.** A pull makes no commit. The student's next proposal is the merge commit (two parents), and shows their own message with "also brought in changes from main" underneath.

## 1. Files changed or added

| File | What changed |
| --- | --- |
| `lib/team/pull.js` (new) | The new-changes count and list, starting a pull (a clean pull is written straight away; with conflicts, nothing is written), the working-files token, and submitting resolutions with the restart checks. |
| `lib/team/branch.js` | Propose: a second parent after a pull, the pull request's base follows the branch's base, and the proposal rule change in section 4. Adds `ancestorIds`, `pulledSinceProposal` and `ownChanges` (recommendation 1). Commit lists mark merge commits. Timeline line for a pull. |
| `lib/team/index.js` | Exports the new module. |
| `routes/team.js` | `POST /:id/branch/pull` and `POST /:id/branch/pull/resolve`, both for the branch owner only. The branch page now passes the new-changes data, main's files from the last pull, and the "just pulled" flag. A restart answers 409 with `restart: true`. |
| `public/js/team-branch.js` | The "Main has N new changes · Pull" bar, with its list on hover or tap and "Pull first…". A Pull button in the needs-pull message, "Now propose your change again…", and "You're up to date with main." The change dots and Propose dialog follow recommendation 1, and Propose is allowed when a pull needs recording (section 4). |
| `public/js/team-conflicts.js` (new) | The conflict screen (described below). |
| `views/web-ide.ejs` | Team mode only: the new-changes bar, the conflict screen's markup and styles, and loading the new script. Nothing outside the team blocks changed. |
| `views/team-pr.ejs`, `views/admin-team.ejs` | Commit lists add "also brought in changes from main". The teacher's timeline shows pulls, with the number of conflicts resolved. |
| `test/team-pull.test.js` (new) | 8 tests for this milestone. |

**The conflict screen** shows one conflict at a time, with a plain-words explanation:
- **Line conflicts:** "Main now says" on the left and "You wrote" on the right, with context lines. Choices: Keep main, Keep mine, Keep both, Edit by hand.
- **Files deleted on one side and changed on the other:** keep the remaining version, or delete it.
- **Files both sides added:** Keep main's, Keep mine, Keep both, Edit by hand.

Back and Next move between conflicts. Finish shows a last look at the resulting files, and Submit saves them. Cancel and Escape close the screen and change nothing. If the submit is refused because something changed, the pull starts again.

## 2. Counting new changes, and spotting changed working files

**New changes:** one recursive query collects the ancestors of the branch's `base_commit_id` through `commits.parent_ids`. N is the number of merged pull requests whose `merged_commit_id` isn't among them, exactly as the brief defines it. The tests check the count after a fast-forward, after a merge commit and after a pull. If one of the student's own pull requests was merged with a merge commit, it's counted, because their base didn't move, and the list shows it as "you".

**Working files changing during resolution:** when a pull with conflicts starts, the server sends a token: a SHA-256 hash of the branch's base commit id and its working files, sorted by path. On submit, the server takes the branch row lock (the same one Propose takes), recomputes the hash, and compares both the token and main's head. If either differs, it answers "Starting again" and the screen starts a new pull. Hashing content means an autosave that changed nothing doesn't force a restart. Before any pull, the page saves pending edits, as Propose does, and while the conflict screen is open it covers the editor.

## 3. Acceptance checks

All 68 tests pass: 60 from earlier milestones plus 8 new ones. They run against the local database, creating their own users and projects and deleting them afterwards. Every check marked (browser) was also done by hand in Chrome on a temporary local server. It also used only its own records and deleted them when it stopped.

**Pull without conflicts**

- [x] **Different files, both merged:** two students edit different files and both pull requests merge, one as a fast-forward and one with a merge commit. Both students pull with no conflicts and end up with both changes. (browser)
- [x] **A student's unproposed edits survive a pull.**
- [x] **After pulling,** the bar disappears ("You're up to date with main" shows once), and the branch's base is main's head. No commit is made. (browser)
- [x] **The count and list match** the pull requests merged since the branch's base. (browser: tapping the count shows the list)

**Conflicts**

- [x] **The full needs-pull flow:** two students change the same line of `style.css`. The second pull request needs a pull. Its author pulls and resolves, then proposes again, which updates the same pull request with its base set to main's head. The tag clears, and the reviewer's merge fast-forwards. (browser, including Edit by hand)
- [x] **Both add lines at the end of a file:** Keep both gives main's lines, then the student's.
- [x] **Changes on neighbouring lines** are a line conflict, shown with the plain-words explanation. (browser)
- [x] **Edit by hand** opens with main's lines, then the student's, with no markers. (browser)
- [x] **File-level conflicts:**
  - Main deleted a file the student changed: Delete it removes it.
  - Both added a file: Keep both gives main's content, then the student's. (browser)
  - The student deleted a file main changed: Keep main's restores main's version.
  - The server refuses a missing choice, an extra path, and "delete" for anything but a delete-vs-change conflict.
- [x] **Cancel writes nothing:** starting a pull with conflicts leaves the branch pointers and every working file (including `updated_at`) unchanged. Cancel only closes the screen.
- [x] **Main moving during resolution** makes the submit answer "Main changed while you were resolving…" with nothing written, and the new pull uses the new main.
- [x] **Working files changing in another tab** during resolution makes the submit restart, with nothing written.
- [x] **No `<<<<<<<` markers:** none in what the screen receives, in any saved working file, or on the branch page. (browser: checked the database after the merge)

**Proposing after a pull**

- [x] **The next proposal has two parents**: the old head, then main's head at the pull.
- [x] **The pull request's `base_commit_id` updates on every proposal,** and approving afterwards fast-forwards. (browser)
- [x] **Merge commits from pulls** show "also brought in changes from main" (recommendation 3). (browser)
- [x] **A reviewer with the old page open** gets "This pull request changed while you were reviewing" after the author's new proposal. Tested on the server side. The page reload is milestone 5's existing behaviour, not re-tested here.
- [x] **The new-changes count is correct** after a fast-forward, after a merge commit and after a pull.

**Security**

- [x] **Only the owner pulls.** The pull routes take no branch id, so a student only ever pulls their own branch. A test confirms another student's branch is untouched.
  - Reviewer-only and removed members get 403 for both pull and resolve.
  - Non-members and the teacher get 404.
  - All conflict screen content is shown as text.

**Nothing else broke**

- [x] **Review, merge and threads:** all milestone 5 tests pass, and I reviewed, approved and merged in the browser.
- [ ] **A personal project:** not clicked through in a browser, because that needs Google sign-in. The only `web-ide.ejs` changes are inside its team-only blocks.
- [ ] **Listings, data addresses, the ladder editor, the progress grid and the Python problems:** not clicked through. Their code didn't change, and their tests pass.

## 4. Unsure about, or did differently

- **Propose's "is there anything to propose?" rule changed in two ways.** This goes beyond the brief's two Propose changes. Both came out of testing.
  1. **Keep mine everywhere.** If a student pulls and resolves every conflict with Keep mine, their files can end up exactly as they last proposed them. The old rule then refused with "no changes", so the pull request could never be updated and stayed stuck on "Needs pull by author". Now a pull since the last proposal can always be recorded on an **active** pull request. The page explains this when the student has nothing new of their own.
  2. **Only main's changes.** After a pull, the old rule would also let a student with no pull request propose nothing but main's changes, which makes an empty pull request. Now only the student's own changes (recommendation 1) count when there's no active pull request to update.
- **Wording.** The brief's second file-level case says "You changed this file. Main deleted it." I took that to mean the opposite case, so the screen says "You deleted this file. Main changed it." and offers Keep main's version or Delete it.
- **After a pull, the page reloads.** The editor then shows the new files. Any edits typed before the pull were saved first.
- **"Now propose your change again so the reviewer can merge it."** This shows when the student's open pull request needs a pull, they've pulled since, and main hasn't moved again.
- **Keep both for an added file** puts a line break between main's content and the student's if main's content doesn't end with one.
