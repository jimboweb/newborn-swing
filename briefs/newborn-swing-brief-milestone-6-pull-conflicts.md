# Newborn Swing Brief: Milestone 6, Pull and Conflicts

Dec 14, 2026

Students can bring their teammates' merged changes into their own branch with **Pull**. When their work and main's changes overlap, a conflict screen walks them through each conflict one at a time, in plain words, without Git's conflict markers. A pull request blocked by "Needs pull by author" can then be merged.

This builds on milestones 3, 4 and 5, and is deployed right after milestone 5, before students use team projects. Build only what this brief describes.

**This milestone should need no database changes.** If you find you need a migration, stop and explain why before going further.

**Testing rule:** test scripts may only create and delete records they created themselves. They must never modify or delete existing records, locally or anywhere else.

## 1. The most important rules

1. **A conflicted result is never written.** A student's working files change only when the pull has no conflicts, or when every conflict has been resolved and submitted. `mergeFiles` leaves conflicted paths out of its merged files; writing that result would delete them.
2. **Nothing the student typed is ever lost.** Their uncommitted edits are part of the pull. Cancelling a conflict screen changes nothing.
3. **Students never see `<<<<<<<` markers,** anywhere.

## 2. Read first, then report before writing code

**Read:**

- `lib/team/`: `mergeFiles` and the shape of its conflicts (`lines` and `file` kinds, regions, context and `chunks`), `diffFiles`, `createCommit`, and `branch.js` (`propose`, working-file saves).
- `lib/team/review.js` from milestone 5: the merge, `mergePreview`, how "Needs pull by author" is computed, the `merge_blocked` event, and the check that refuses a decision when the pull request's head changed during review.
- The team mode of `web-ide.ejs` and `public/js/team-branch.js`.

**Then report, and wait for my go-ahead before writing code:**

1. The files you plan to change or add.
2. How you'll count "N new changes" (section 4).
3. How you'll detect that the student's working files changed during conflict resolution (section 6).
4. Anything in this brief that conflicts with the code.

## 3. How Pull works

**Pull** merges main into the student's branch:

- **base** = the files of the branch's `base_commit_id`;
- **ours** = the branch's current **working files** (including edits not yet proposed);
- **theirs** = the files of main's current head.

Run `mergeFiles(base, ours, theirs)`.

- **No conflicts:** in one transaction, write the merged files to the branch's working files (adding, changing and deleting files as the merge says), and set the branch's `base_commit_id` to main's head. **No commit is created.** Show "You're up to date with main."
- **Conflicts:** write nothing, and open the conflict screen (section 6).
- **Main hasn't moved** (main's head is the branch's `base_commit_id`): nothing to do; the Pull button isn't shown.

Read-only branches (removed members, reviewer-only members) can't pull.

## 4. The "Main has new changes" banner

- When main's head isn't the branch's `base_commit_id`, the team banner shows: "Main has 2 new changes · **Pull**".
- **N** is the number of merged pull requests in this project whose `merged_commit_id` is **not** the branch's `base_commit_id` or one of its ancestors. (For a fast-forward, milestone 5 records the pull request's head as its merged commit, so this works for both kinds of merge.) Walking the ancestors is cheap at this size. Hovering or tapping the count lists those pull requests' titles and authors. Report if you find a reason this definition doesn't work.
- When the student opens their branch and main has moved, the banner is shown prominently with: "Pull first, so you're working on the latest version."
- It never pulls automatically.

## 5. Proposing after a pull

Two changes to milestone 4's Propose:

1. **Merge history.** If the branch's `base_commit_id` isn't already an ancestor of (or equal to) the branch's head commit, the new commit has two parents: `[branch head, base_commit_id]`. This records that main was merged in, as Git would. Otherwise it has one parent, as now.
2. **The pull request's base follows the branch.** Every proposal sets the pull request's `base_commit_id` to the branch's current `base_commit_id`, whether it's creating the pull request or updating it. After a pull, the pull request's base is main's head at that moment, so the reviewer's merge works from the right starting point, and usually fast-forwards.

After this, a pull request that showed "Needs pull by author" should no longer conflict, and milestone 5's queue tag clears on its own because it's computed.

**Expected side effect:** because proposing updates the pull request's head, a reviewer who still has the old version of the pull request page open will get milestone 5's "This pull request changed while you were reviewing" when they decide, and the page reloads. That's correct; don't change it.

**Commit list:** on the pull request page and the teacher's page, show a merge commit created by a pull as "Brought in changes from main" rather than as one of the student's own commits.

## 6. The conflict screen

When Pull finds conflicts, the student sees them **one at a time**: "Conflict 1 of 3 · style.css".

**Line conflicts:**

- An explanation at the top, in plain words: "You and your team changed the same lines, or lines right next to each other, so Newborn Swing can't tell which to keep." (Changes on neighboring lines count as a conflict, the same as in Git. Students will otherwise think they did something wrong.)
- Left: **Main now says** (theirs). Right: **You wrote** (ours). A few lines of context above and below, from the conflict's `chunks`.
- Buttons:
  - **Keep main:** use main's lines.
  - **Keep mine:** use the student's lines.
  - **Keep both:** main's lines, then the student's.
  - **Edit by hand:** an editor pre-filled with main's lines, then the student's, with no markers, to change freely.
- The most common case will be two students adding lines at the end of the same file. Keep both is the usual right answer there.

**File-level conflicts:**

- "Main deleted this file. You changed it." **Keep my version** or **Delete it**.
- "You changed this file. Main deleted it." is the same choice, worded the other way round.
- "You and main both added a file called `x`." **Keep main's**, **Keep mine**, **Keep both** (main's content, then the student's), or **Edit by hand**.

**Moving through:**

- **Back** and **Next** between conflicts. A choice can be changed until the student submits.
- **Finish** is enabled once every conflict has a choice. It shows the resulting files for a last look, then submits.
- **Cancel** at any point: nothing changes.

**Submitting:** the client sends the resolved content for each conflicted path, plus the main head and a token for the working files it started from. The server, in one transaction:

1. checks main's head hasn't moved. If it has: "Main changed while you were resolving. Starting again with the new version," and restart the pull from the beginning;
2. checks the student's working files haven't changed since the pull started (for example in another tab). If they have, restart the same way;
3. checks every conflicted path has a resolution, and that the paths and sizes follow the milestone 3 rules;
4. builds the final files: the merge's clean files plus each resolved path (a "Delete it" choice means the path is absent);
5. writes them to the branch's working files, and sets `base_commit_id` to main's head.

No commit is created; the student's next Propose records it (section 5).

## 7. The "Needs pull by author" flow

- The author's banner (milestone 5) now has a **Pull** button: "Your pull request can't be merged until you pull main into your branch · Pull".
- After pulling and resolving, the banner says: "Now propose your change again so the reviewer can merge it."
- When they propose, the pull request is updated (section 5), and the reviewer can merge it.

## 8. Timeline

Add "Dev pulled the latest changes from main". Don't add a line for each conflict.

## 9. Security

- Only the branch's owner can pull, resolve and submit, and only on an editable branch. Check this on the server.
- Every preview during or after a pull uses the shared sandboxed preview helper.
- File contents in the conflict screen are shown as text (in Monaco or escaped), never as HTML.

## 10. Do not touch, and out of scope

**Do not change:**

- `mergeFiles` and the merge table's behavior. If you think it's wrong, report it instead.
- Milestone 5's review rules, merge, `mergePreview` and head checks in `lib/team/review.js`, except that the pull request's base now updates on propose (section 5).
- The personal-project IDE's behavior.
- The shared sandboxed preview helper and `preview-doc.js`.
- The database tables.
- Site publishing, listings and the data addresses.
- The checkpoint card system, card editor, ladder editor and card seed data.
- Student progress tracking and the teacher progress grid.
- The menu data feature.
- The Python problems and the Python runner.
- Google sign-in, sessions and cookie settings.

**Out of scope:**

- The task board and viewing teammates' branches (milestone 7).
- Undo, contributions view and publishing the team page (milestone 9).
- Python team projects and the test gate.

## 11. Acceptance checks and report

**Pull without conflicts**

- [ ] Two students edit different files; both pull requests merge; both students pull with no conflicts and end up with both changes.
- [ ] A student's unproposed edits survive a pull.
- [ ] After pulling, the banner disappears and the branch's base is main's head.
- [ ] The banner's count and list match the pull requests merged since the branch's base.

**Conflicts**

- [ ] Two students change the same line of `style.css`. The second pull request shows Needs pull by author. Its author pulls, resolves on the conflict screen, proposes again, and the reviewer merges it.
- [ ] Two students both add lines at the end of the same file. Keep both gives main's lines, then the student's.
- [ ] Changes on neighboring lines show the plain-words explanation.
- [ ] Edit by hand opens with both versions and no markers.
- [ ] Each file-level case (deleted vs changed, both added) offers its choices and gives the right result.
- [ ] Cancel at any point leaves the working files exactly as they were.
- [ ] If main moves during resolution, submitting restarts the pull with the new main.
- [ ] If the working files change in another tab during resolution, submitting restarts.
- [ ] No `<<<<<<<` marker appears anywhere, in the screen or in any saved file.

**Proposing after a pull**

- [ ] The next proposal after a pull has two parents, the second being main's head at the pull.
- [ ] The pull request's `base_commit_id` updates on every proposal; after a pull with no new main changes, approving fast-forwards.
- [ ] Merge commits from pulls appear as "Brought in changes from main" in the commit list.
- [ ] A reviewer with the pull request page open from before the author's new proposal gets "This pull request changed while you were reviewing", and the reloaded page shows the new version.
- [ ] The new-changes count is correct after a fast-forward merge, after a merge commit, and after a pull.

**Security**

- [ ] A student can't pull or submit resolutions on another student's branch, or on a read-only branch.

**Nothing else broke**

- [ ] Review, merge and comment threads work as in milestone 5.
- [ ] A personal project works as before: cards, Menu data, publishing, List my restaurant, autosave, preview and console.
- [ ] Listings, the data addresses, the ladder editor, the progress grid and the Python problems work as before.

**Report back with:**

1. A list of every file changed or added, with one line on what changed.
2. How you counted new changes, and how you detected changed working files during resolution.
3. The results of each check above, and anything you couldn't check.
4. Anything you were unsure about, or did differently from this brief, and why.
