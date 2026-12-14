# Report: milestone 4, student branches and Propose change

Brief: `briefs/newborn-swing-brief-milestone-4-student-branch.md`. Not committed or deployed yet.

**No database changes.** Nothing was added to the migrations, and no table was altered.

The four decisions agreed before starting:

1. **Removed members** can open the team home and their branch read-only by direct link. Every save and propose answers 403. The dashboard link only shows for current members.
2. **Rename** was added to the team IDE only.
3. **Reviewer-only members** get a read-only branch with a note.
4. **The preview builder** moved from the personal IDE into a shared file, so the team home can show main's preview.

## 1. Files changed or added

| File | What changed |
| --- | --- |
| `lib/team/branch.js` | New: membership and read-only reasons, working-file save/create/rename/delete within the path rules and limits, changes since the head commit, `propose` (one transaction, with a place for the test gate), pull request reads, team home data, plain-words timeline |
| `lib/team/index.js` | Exports the new module |
| `routes/team.js` | New: `/team`, `/team/:id`, `/team/:id/branch` and its file, changes and propose routes. 404 for anyone who was never a member |
| `server.js` | Mounts `/team`. JSON body limit is 2 MB for `/team/` routes only (see section 4) |
| `views/team-home.ejs` | New: members, Go to my branch, my pull request, main's files with a sandboxed preview, timeline |
| `views/team-list.ejs` | New: list for a student on more than one team. `/team` skips straight to the project when there's only one |
| `public/js/team-branch.js` | New: the team banner, change dots, struck-through deleted files, rename, and the Propose dialog with a Monaco diff editor |
| `public/js/preview-doc.js` | New: the preview builder, moved word for word out of `web-ide.ejs` |
| `views/web-ide.ejs` | Uses `preview-doc.js`, and adds the team mode (section 2) |
| `routes/index.js`, `views/student-dashboard.ejs` | Team projects tile, only for current members |
| `routes/adminTeams.js`, `views/admin-team.ejs` | Pull requests section, labeled "review comes in the next update", plus timeline lines for proposals |
| `views/admin-team-pr.ejs` | New: a pull request's commits, plus a read-only side-by-side diff of each file against its `base_commit_id` |
| `views/partials/team-nav.ejs` | Styles for pull request tags and commit lists |
| `test/team-branch.test.js` | New: 14 tests. They cover the library, and the real routes through a small app signed in as test users |

## 2. How the team IDE and the personal IDE share code

There is one view, `web-ide.ejs`, with an optional `team` setting. The personal route never passes it, so `TEAM` is `null` there.

- **Shared:** the file tabs, Monaco, autosave, preview, console, "What the browser built", and image upload.
- **Left out of the team IDE:** the card drawer button, Menu data, the publish bar and List my restaurant. The team route doesn't pass what they need, the same way the teacher's read-only view already leaves them out. The card drawer's hidden, closed panel is still in the page, because the Escape-key code looks it up, but nothing can open it.
- **Team-only code:** it lives in `public/js/team-branch.js`, which is loaded only for team branches. Every hook into it from the main script is an `if (TEAM)` line.
- **The one shared change:** file addresses are now built by `fileUrl()`. It returns exactly the old `/projects/:id/files/:fileId` address for personal projects. Team files are addressed by name, because `working_files` has no id column.

**How I checked the personal IDE is unchanged:**

- **Rendered page, before vs after:** I rendered the personal IDE (owner and teacher read-only) with the old and new template and compared them. Apart from moved comments, the only additions are the `preview-doc.js` script tag, the wrapper around it, and lines that only run when `TEAM` is set.
- **Preview output, old vs new builder:** I ran the old builder (from git) and the shared one on five sample projects. The output was identical, including what the console uses to map errors back to file and line:
  - CSS and JS inlining, missing scripts, CDN scripts and JSON blocks;
  - links;
  - pages with no `<head>`;
  - missing files.
- **In a browser:** the personal IDE showed CSS and console output, reported an error as "app.js, line 2", and followed a preview link with its Back link.

## 3. Check results

All 50 tests pass (`npm test`). The tests and the temporary browser-test server left no records behind; I checked the counts afterwards.

**Student branch**

- [x] **Team projects link shows only for current members.** Tested: removed members and non-members don't get it.
- [x] **Team home shows members, roles, main's files with a sandboxed preview, my pull request and the timeline.** Tested, and checked in a browser; links inside main's preview work.
- [x] **The branch IDE edits, autosaves, creates, renames and deletes files within the limits, with preview and console working.** Tested:
  - path rules, 50 files, and 200,000 characters (exactly at the limit is fine, one more is refused);
  - names that already exist get a 409.
  
  In a browser: typing, autosave, preview, console, rename and delete.
- [x] **Card drawer, Menu data, publish bar and List my restaurant don't appear.** Checked in the rendered page (tested) and in a browser.
- [x] **Changed-file dots match the differences from the head commit, including a deleted file.** Checked in a browser:
  - a new file, a renamed file and a changed file got dots;
  - an unchanged file didn't;
  - deleted files showed struck through;
  - the banner count matched.

**Propose change**

- [x] **Propose is disabled with no changes, and the server refuses one.** Tested, and seen in a browser.
- [x] **A first proposal makes one commit and one open pull request, and moves head and pushed.** Tested. It also checks the parent, author, message, and that the pull request's base is the branch's base.
- [x] **Proposing again adds a commit to the same pull request.** Tested, including a pull request in `changes_requested`, which goes back to `open`. Two proposals at the same moment leave exactly one pull request.
- [x] **Edits typed in the last few seconds are included.** Checked in a browser.
  - The first try **found a bug**: saving pending edits before Propose failed in team mode, so Propose stopped with "could not be saved" instead of proposing anything.
  - I fixed it in `fileUrl`, and the retry included a line typed just before clicking.
  - There's no automated test for this one: it's in the page's JavaScript, which the tests don't run.
- [x] **Main's files and main's head are unchanged after any proposal.** Tested.

**Teacher**

- [x] **The project page lists pull requests with their commit messages, and the diff is read-only.** Tested, and checked in a browser.

**Security**

- [x] **Non-members get 404 on every route.** Tested on all seven routes, for a student and for the teacher, by calling them directly.
- [x] **A student can't save to or propose on another student's branch.** The routes have no branch id, so they can only reach the caller's own branch. Tested that one student's edits and proposals don't touch the other's.
- [x] **A removed member's branch opens read-only and refuses saves and proposals.** Tested: all four writes are 403. Reviewer-only members are refused the same way, in the library tests. Checked in a browser.
- [x] **A file with a script that calls a teacher route does nothing harmful in a team preview.** Every team preview (home, branch IDE) goes through the shared sandbox helper. There's no `allow-same-origin` anywhere (tested). Titles, messages and files containing `<script>alert(1)</script>` show as text on every team page (tested). I didn't watch such a script run in a browser.

**Nothing else broke**

- [~] **Personal IDE:** verified as described in section 2. I didn't click through cards, Menu data, publishing or List my restaurant on a real personal project, because the local server needs Google sign-in. Their code wasn't changed; it's only gated by settings the personal route still sets.
- [~] **Listings, data addresses, ladder editor, progress grid, Python problems:** their code wasn't touched, and the existing tests still pass. Not clicked through.

## 4. Unsure about, or done differently from the brief

- **JSON size limit for team routes.** The app's 100 KB JSON limit is smaller than a 200,000-character file. I raised it to 2 MB for `/team/` routes only, and every other route keeps the default. The personal IDE still has the old limit, which is unchanged.
- **Proposal message.** A pull request keeps its first message as its title. Each later proposal's message goes on its commit, and the teacher sees them all as the commit list.
- **"Commits since it opened"** means the commits on the pull request's branch from when it was opened up to its head. This is right for stage 1. Milestone 6 (pulling main into a branch) may need to revisit it, since a merge commit will then appear in that list.
- **Single active pull request.** This is enforced by locking the branch's row during Propose, not by a database constraint, because the brief said no migration. Tested with two proposals at the same moment.
- **Timeline wording.** Students see "Teacher" for the teacher's actions, as in the brief's example. The teacher page still shows names.
- **Renaming** a file shows as one file deleted plus one added, in the dots and in the diff. The changes are stored by file name, so there's no way to tell a rename apart.
