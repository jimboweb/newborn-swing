# Newborn Swing Brief: Milestone 5, Review and Merge

Dec 14, 2026

Reviewers and the teacher can review a student's pull request, see what it changes, and approve and merge it into main, ask for changes, or decline it. Every pull request gets a comment thread the whole team can read and reply to, so builders in different class periods can talk.

This builds on milestones 3 and 4. Milestone 6 (Pull and conflicts) will be deployed right after this one, before students use team projects. Build only what this brief describes.

**This milestone should need no database changes.** Every team table already exists. If you find you need a migration, stop and explain why before going further.

**Testing rule:** test scripts may only create and delete records they created themselves. They must never modify or delete existing records, locally or anywhere else. Production has real team projects, listings and student work; leave them alone.

## 1. The most important rule

**A merge with any conflict is never committed, and its result is never written to main or to anyone's working files.** `mergeFiles` leaves conflicted paths out of its merged files, so saving that result would delete those files. When a merge has conflicts, the pull request is marked as needing a pull by its author, and nothing changes.

## 2. Read first, then report before writing code

**Read:**

- `lib/team/`: `mergeFiles`, `diffFiles`, `createCommit`, `readCommitFiles`, and `branch.js` (`propose`, pull request reads, the timeline).
- `routes/team.js`, `routes/adminTeams.js`, `views/admin-team-pr.ejs`, and the team mode of `web-ide.ejs`.
- The shared sandboxed preview helper and `preview-doc.js`.

**Then report, and wait for my go-ahead before writing code:**

1. The files you plan to change or add.
2. How you'll record which head commit a reviewer last reviewed, without a migration (see "Updated" below). My suggestion is to store it in the `data` of the review's `team_events` row.
3. Anything in this brief that conflicts with the code.

## 3. Who can do what

| Action | Contributor | Reviewer | Teacher |
| --- | --- | --- | --- |
| View any pull request in the project and its thread | Yes | Yes | Yes |
| Comment on any pull request | Yes | Yes | Yes |
| See the review queue | No | Yes | Yes |
| Approve and merge, ask for changes, decline | No | Yes, never on their own pull request | Yes, any |
| Act on a pull request another reviewer already asked for changes on or declined | No | No | Yes |

- Only current members can view or comment. A removed member can still view their own pull requests, read-only.
- Check every rule on the server. Hiding buttons isn't enough.

## 4. Review queue: `/team/:id/reviews`

For reviewers and the teacher. Also link it from the teacher's milestone 3 project page, replacing the "review comes in the next update" label.

- Pull requests with status `open`, oldest first.
- Each shows its author, title, files changed, when it was proposed, and a count of unread comments.
- **Updated** tag: shown when the pull request's head commit has changed since this reviewer last made a decision on it.
- **Needs pull by author** tag: shown when merging it into main's current head would conflict. Compute this when the queue loads; don't store it.
- A reviewer's own pull requests are listed but can't be opened for review (they can still open them as the author).

## 5. The pull request page: `/team/:id/pr/:prId`

One page for everyone. Review controls appear only for those allowed to use them.

**Header:** author, title, status, and the list of commit messages.

**Changes:** a side-by-side diff (Monaco diff editor) of every changed file, comparing the pull request's `base_commit_id` with its head. Added, removed and changed files are labeled.

**Before and after:** two previews, side by side or as tabs, both through the shared sandboxed preview helper:

- **Main now:** main's current head.
- **With this change:** the result of merging the pull request into main's current head, computed in memory and never saved.
- If that merge would conflict, show "This change can't be merged until its author pulls" instead of the second preview.

**Comment thread:** every comment and every review decision, in time order, each with who wrote it and when. Decisions are shown as "Dev asked for changes: ..." and similar. A box to add a comment. Opening the page marks the thread read for that user (`pr_reads`).

**Review controls** (for those allowed):

- **Approve and merge:** disabled until the reviewer has opened the "With this change" preview in this visit. Records `ran_program = true`.
- **Ask for changes:** a comment is required. Sets status `changes_requested`.
- **Decline:** a comment is required. Sets status `declined`.
- An optional comment can go with Approve.
- The teacher can also **Reopen** a declined pull request, setting it back to `open`.

## 6. Merging

When a reviewer clicks **Approve and merge**, the server, in one transaction, with main's branch row locked:

1. Checks that main's head is the same one the reviewer's page was showing (the page sends it). If main has moved, refuse with "Main changed while you were reviewing. Look again," and reload the page.
2. **If main's head equals the pull request's `base_commit_id`:** fast-forward. Main's head and pushed pointers move to the pull request's head commit.
3. **Otherwise:** run `mergeFiles(base, ours, theirs)` with base = the pull request's `base_commit_id` files, ours = main's head files, theirs = the pull request's head files.
   - **Any conflict:** refuse with "Needs pull by author". Nothing is written (section 1).
   - **No conflicts:** create a merge commit on main with the merged files, parents `[main head, pull request head]`, author = the pull request's author, message "Merge pull request #<id>: <title>". Main's head and pushed pointers move to it.
4. Sets the pull request to `merged` with `merged_commit_id`, records a `pr_reviews` row (`approve`), and a `team_events` row.
5. **Fast-forward only:** if the author's branch head is still the pull request's head commit, set the author's branch `base_commit_id` to main's new head, so their branch isn't shown as behind. After a merge commit, leave the author's base alone; milestone 6's Pull brings them up to date.

Merging never touches anyone's working files.

## 7. What the student sees

In the branch IDE's team banner and on the team home:

- **Open:** "Pull request open: waiting for review", plus the number of unread comments, linking to the pull request page.
- **Changes requested:** the reviewer's comment is pinned under the banner until the student proposes again. Proposing again sets the pull request back to `open` (milestone 4 already does this).
- **Needs pull by author:** "Your pull request can't be merged until you pull main into your branch." (Milestone 6 adds the Pull button.)
- **Merged:** "Your change was merged into main", shown once on the student's next visit and on the team home. Their next proposal starts a new pull request.
- **Declined:** the reviewer's comment, and "Your work is still on your branch. You can change it and propose again." Their next proposal starts a new pull request.

## 8. Timeline

Add plain-words lines for comments ("Maya commented on Dev's change"), requests for changes, declines, merges and reopens. Students see "Teacher" for the teacher, as in milestone 4.

## 9. Security

- Every route checks membership and role on the server, as in section 3.
- An author can never approve, decline or ask for changes on their own pull request, even if they're a reviewer.
- Both previews go through the shared sandboxed preview helper.
- Comments, titles, messages and file contents are shown as escaped text.

## 10. Do not touch, and out of scope

**Do not change:**

- The personal-project IDE's behavior.
- The shared sandboxed preview helper and `preview-doc.js` (use them; don't change them).
- `lib/team/merge.js` and the database tables.
- How Propose works, except that its result now appears in the review queue.
- Site publishing, listings and the data addresses.
- The checkpoint card system, card editor, ladder editor and card seed data.
- Student progress tracking and the teacher progress grid.
- The menu data feature.
- The Python problems and the Python runner.
- Google sign-in, sessions and cookie settings.

**Out of scope:**

- Pull, "Main has new changes", the conflict screen, and updating a pull request's base after a pull (milestone 6).
- The task board and viewing teammates' branches (milestone 7).
- Undo, contributions view and publishing the team page (milestone 9).
- Python team projects and the test gate.

## 11. Acceptance checks and report

**Review**

- [ ] The queue lists open pull requests oldest first, with Updated, Needs pull by author and unread counts.
- [ ] A reviewer can't review their own pull request, through the page or by calling the routes directly.
- [ ] A contributor who isn't a reviewer can view and comment, but can't make decisions.
- [ ] Approve stays disabled until "With this change" has been opened.
- [ ] Ask for changes and Decline both require a comment.
- [ ] The teacher can act on a pull request a student reviewer asked for changes on, and can reopen a declined one.

**Merging**

- [ ] With main unchanged since the pull request opened, approving fast-forwards main to the pull request's head.
- [ ] With main changed in other files, approving creates a merge commit with two parents, and main contains both changes.
- [ ] With main changed in the same lines, approving is refused with Needs pull by author, and main, every branch and every working file are unchanged.
- [ ] If main moves while a reviewer has a pull request open, approving is refused and the page reloads.
- [ ] Merging never changes any working files.

**Student view and threads**

- [ ] The author sees each status: open, changes requested (comment pinned), needs pull, merged, declined.
- [ ] Comments and decisions appear in one thread in time order, and unread counts clear when the thread is opened.
- [ ] The timeline shows comments, decisions and merges.

**Security**

- [ ] A comment or title containing `<script>alert(1)</script>` shows as text.
- [ ] Both previews use the sandbox helper.

**Nothing else broke**

- [ ] A personal project works as before: cards, Menu data, publishing, List my restaurant, autosave, preview and console.
- [ ] Propose, the team home and the branch IDE work as in milestone 4.
- [ ] Listings, the data addresses, the ladder editor, the progress grid and the Python problems work as before.

**Report back with:**

1. A list of every file changed or added, with one line on what changed.
2. How you recorded which head commit a reviewer last reviewed.
3. The results of each check above, and anything you couldn't check.
4. Anything you were unsure about, or did differently from this brief, and why.
