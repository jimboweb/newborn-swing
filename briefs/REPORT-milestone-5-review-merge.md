# Report: Milestone 5, Review and Merge

Dec 14, 2026

Reviewers and the teacher can now review pull requests and approve and merge, ask for changes, or decline. Every pull request has a comment thread the whole team can read. No database changes: everything uses the existing team tables.

Before coding I raised four points, and you approved my recommendation on each:

1. **"Needs pull by author" is computed, not stored.** It's worked out every time a page loads. A refused merge records a `merge_blocked` timeline event; the pull request stays `open`.
2. **Reopen is refused if the branch already has a newer active pull request,** keeping milestone 4's one-active-pull-request-per-branch rule.
3. **"Merged" is shown once using `pr_reads`.** The author sees it if they last read the pull request before it was merged; seeing it marks it read.
4. **The teacher can use `/team/:id/reviews` and `/team/:id/pr/...`**, but not the student-only team pages.

## 1. Files changed or added

| File | What changed |
| --- | --- |
| `lib/team/review.js` (new) | Permissions, the review queue, the pull request page data, the merge computed in memory (`mergePreview`), comments, decisions, approve and merge, reopen, unread counts, and the author's status view. |
| `lib/team/branch.js` | Timeline wording for comments, requests for changes, declines, merges, reopens and blocked merges. Exports `pullRequestFiles`. `propose` is unchanged. |
| `lib/team/index.js` | Exports the new module. |
| `routes/team.js` | Loads review access for members and the teacher; member-only routes stay member-only. New routes: `GET /:id/reviews`, `GET /:id/pr/:prId`, and posts for `comments`, `approve`, `changes`, `decline` and `reopen`. The branch page and Propose now return the richer pull request status. |
| `routes/adminTeams.js` | `/admin/teams/:id/pulls/:prId` now redirects to the shared pull request page. |
| `views/team-pr.ejs` (new) | The one pull request page: header, commits, Monaco side-by-side diff, the "Main now" and "With this change" previews, the thread, the comment box and the review controls. |
| `views/team-reviews.ejs` (new) | The review queue. |
| `views/admin-team-pr.ejs` | Removed; replaced by `team-pr.ejs`. |
| `views/admin-team.ejs` | "Review queue" button in place of the "next update" label; pull request links go to the new page; timeline lines for the new events. |
| `views/team-home.ejs` | My pull request shows each status, the unread count, the pinned comment and a link. New "Team pull requests" list, and a Review queue button for reviewers. |
| `public/js/team-branch.js` | The banner shows each status with unread comments and a link, plus the pinned reviewer comment under the banner. |
| `views/web-ide.ejs` | Team mode only: styles and an element for the pinned comment. Nothing outside the team blocks changed. |
| `test/team-review.test.js` (new) | 10 tests for this milestone. |
| `test/team-branch.test.js` | One milestone 4 check updated: the old teacher page now redirects, and the same escaping checks run on the new page. |

## 2. How the last-reviewed head is recorded

As you suggested. Each decision's `team_events` row (`pr_merged`, `pr_changes_requested`, `pr_declined`) stores `head_commit_id` in its `data`. The queue looks up the caller's latest decision event on each open pull request. **Updated** appears when that `head_commit_id` differs from the pull request's current head. A reviewer who never decided on it sees no tag.

## 3. Acceptance checks

All 60 tests pass. That's 50 from earlier milestones plus 10 new ones, run against the local database. Each test creates its own users and projects and deletes them afterwards. I also clicked through the main flow in Chrome on a temporary local server. It also used only its own records, and deleted them when it stopped.

**Review**

- [x] **The queue** lists open pull requests oldest first, with Updated, Needs pull by author and unread counts. Tested, and seen in the browser.
- [x] **A reviewer can't review their own pull request**, through the page or the routes. Approve, changes and decline all return 403, and the page has no review buttons. Their own pull requests are still listed in the queue, marked "Yours".
- [x] **A contributor who isn't a reviewer** can view and comment, but every decision route returns 403 for them. They also can't open the queue (403).
- [x] **Approve stays disabled** until "With this change" has been opened. Tested on the rendered page and in the browser. The server also refuses an approve that doesn't say the preview was opened.
- [x] **Ask for changes and Decline both require a comment.** A blank or spaces-only comment gets a 400.
- [x] **The teacher can act** on a pull request a student reviewer asked for changes on; a second student reviewer can't. The teacher can reopen a declined one. Students can't reopen (403).

**Merging**

- [x] **Fast-forward:** main's head and pushed pointers move to the pull request's head, and no new commit is made. The author's `base_commit_id` moves to main's new head.
- [x] **Merge commit:** with main changed in other lines, the merge commit has parents `[main head, pull request head]` and the author's id. Its message is "Merge pull request #N: title", and main has both changes. The author's base stays put. Seen in the browser too.
- [x] **Conflict:** with the same lines changed, approve is refused with Needs pull by author. The test snapshots every branch pointer, every working file (including `updated_at`) and the commit count before the attempt, and all are identical afterwards. No approve review is recorded; one `merge_blocked` event is. The page sends no merged files for a conflicted merge, and `mergePreview` returns `files: null` whenever there's a conflict.
- [x] **If main moves while a reviewer has the page open,** approving is refused with "Main changed while you were reviewing. Look again." and nothing changes. The page shows the message and reloads.
- [x] **Merging never changes any working files.** Checked after both the fast-forward and the merge commit.

**Student view and threads**

- [x] **The author sees each status:**
  - open, or needs pull;
  - changes requested, with the comment pinned until they propose again;
  - merged, shown once (checked in the browser and by test);
  - declined, with the comment and "Your work is still on your branch…"
- [x] **The thread** has comments and decisions in time order. Unread counts exclude your own comments and clear when the thread is opened.
- [x] **The timeline** shows comments, decisions and merges. "Teacher" appears instead of the teacher's name for students.

**Security**

- [x] **Escaping:** a comment, title, project title or file containing `<script>alert(1)</script>` shows as text on the pull request page (student and teacher), the queue, the team home, the branch IDE and the teacher's project page. File contents can't close a `<script>` tag.
- [x] **Both previews** use `preview-frame.js` and `preview-doc.js` in a sandbox without `allow-same-origin`.

**Nothing else broke**

- [x] **Propose, the team home and the branch IDE** work as in milestone 4: all milestone 4 tests pass, and I saw them in the browser.
- [ ] **A personal project working as before:** not clicked through in a browser, because that needs Google sign-in. The only `web-ide.ejs` changes are inside the team-only blocks.
- [ ] **Listings, the data addresses, the ladder editor, the progress grid and the Python problems:** not clicked through. Their code wasn't changed, and their existing tests pass.

## 4. Unsure about, or did differently

- **The pull request head is also checked.** Every decision sends the head commit the reviewer was looking at. If the author proposed again in the meantime, the decision is refused with "This pull request changed while you were reviewing" and the page reloads. Without this, a reviewer could merge code they never saw.
- **"Opened the preview" is only known by the browser.** The server refuses an approve unless the page says the preview was opened, and records `ran_program = true`, but it can't prove the reviewer looked.
- **Reopen is recorded as a `pr_reviews` row** with decision `reopen`, so it appears in the thread.
- **A declined pull request can only be reopened.** The teacher must reopen it before approving it.
- **"Merged" on the team home.** The banner shows it once; the team home's My pull request keeps showing "Your change was merged into main" until the next proposal.
- **The "Team pull requests" list on the team home is an addition.** Contributors need a way to reach any pull request to read and comment on it, as section 3 allows. A removed member's list shows only their own pull requests.
- **Locks:** approving locks main's branch, then the author's branch, then the pull request. That's the same order Propose uses, so the two can't deadlock.
- **Comments** can be up to 2,000 characters, the same limit as proposal messages.
- **No title column:** the title is the pull request's first message, as in milestone 4.
