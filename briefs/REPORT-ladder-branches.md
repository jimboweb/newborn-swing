# Report: Add Branches in the Ladder Editor, and Wrap the Branch Layout

Dec 15, 2026. Not yet committed or deployed.

## Backups taken first

- **Production:** Heroku backup **b098** (captured Dec 15 before any work touched a database), also downloaded to `C:\Users\JimStewart\db-backups\newborn-swing\prod-b098-2026-12-15.dump`.
- **Local dev database:** `C:\Users\JimStewart\db-backups\newborn-swing\local-dev-2026-12-15-before-ladder-branches.dump`.
  - Note: the migration had already been run twice on the local dev database before this dump was taken. That only created `ladder_branches` and its 4 seed rows; nothing else changed.

## Files changed

| File | Change |
|---|---|
| `db/migrate_ladder_branches.js` (new) | Creates `ladder_branches` and seeds trunk, Visual, Interactive and Data. |
| `db/migrate_ladder_branches_down.js` (new) | Drops `ladder_branches` only. Run by hand. |
| `Procfile` | Runs the new migration at the end of the release step. |
| `lib/ladderBranches.js` (new) | Lists, creates, renames, recodes, moves and deletes branches, with the rules below. |
| `routes/admin.js` | Branch routes (`POST /admin/ladder/branches`, `PATCH`/`DELETE /admin/ladder/branches/:key`, `POST .../:key/move`). New cards, reordering and moving a card between branches all read the branch table instead of hard-coded lists. Card codes may start with two letters. |
| `views/admin-ladder.ejs` | Sections come from the table in its order. Each branch heading shows its code and description, plus ▲ ▼, Edit and Delete branch (not on the trunk). A "New branch" form sits at the bottom. The branch dropdown on each card row lists every branch and is wider (94 → 130px). |
| `routes/cards.js`, `views/cards.ejs` | The student ladder's columns come from the table in its order, with the description under each heading. The columns wrap. |
| `test/ladder-branches.test.js` (new) | 11 tests. |

## The migration

- New table `ladder_branches`:
  - `key`: the value in `checkpoints.branch`. It never changes.
  - `code`, `name`, `description`.
  - `position`: the order.
  - `ordinal_base`: the card-order range, which was hard-coded as 0/1000/2000/3000 before.
- It's named `ladder_branches` because `branches` is already used by team projects.
- It doesn't `ALTER`, `UPDATE`, `DELETE` or `DROP` any existing table.
- The seed uses `ON CONFLICT DO NOTHING`, so a rerun leaves renames alone.

**On a copy of production (restored from b098 into a separate local database, `newborn_swing_prodcopy`):**
- The first run added 4 rows. The second run added 0.
- Counts for all 44 existing tables were identical before and after both runs. The only new line is `ladder_branches 4`.
- Every production card is in one of the four seeded branches: trunk 20, visual 6, interactive 6, data 11. So every existing card still appears.

## Rules as built

- **New branch:**
  - The code is one or two capital letters and must be unused.
  - T is refused (the trunk's code).
  - C is also refused: `db/seed_trunk.js` deletes every card whose code is C followed by a digit, so a C branch would lose its cards if anyone ran the seed.
  - The name is required (at most 40 characters). The description is optional (at most 200 characters).
  - The branch goes last. Its cards are numbered from the next free thousand (4000 for the first new branch).
- **Rename and description:** always allowed. **Code:** can be changed only while the branch has no cards.
- **Reorder:** ▲ ▼ swap a branch with its neighbour. The trunk stays first.
- **Delete:** only an empty branch. The trunk can never be deleted.
- **Cards:** "+ Add" in the new branch makes R1, R2 and so on, exactly as in the other branches. Prerequisites from any branch work as before.
  - They're stored by card id and shown as "Needs X first" in the drawer.
  - A test sets R2 to need R1 and I1, and checks the student page carries both.

## Layout

The student ladder uses `grid-template-columns: repeat(auto-fill, minmax(320px, 1fr))`. That's a CSS grid instead of the brief's `flex-wrap`, as agreed, so a branch that wraps keeps the same width as the ones above it. As you asked, there's no phone adjustment.

Measured in Chrome with 4 branches:

| Width | Card drawer closed | Card drawer open |
|---|---|---|
| 1920 | 4 in one row | 4 in one row |
| 1366 | 3 + 1 wrapped | 2 + 2 |
| 1024 | 2 + 2 | not measured |
| 800 | 2 + 2 | not measured |
| 700 | 1 per row | not measured |
| 400, 360 | 1 per row, **scrolls sideways** (expected: columns don't shrink below 320px) | not measured |

None of the rows from 700px up scroll sideways. The editor still stacks branches, as agreed, and the teacher progress grid is unchanged.

## Acceptance checks

- [x] **Create branch R, "Restaurant Row", and it appears after the existing branches.**
  - Tested with throwaway two-letter codes; no R was created.
  - In the browser, a test branch was created, shown after Data in the editor and on the student ladder, renamed, and moved up and back down.
  - No console errors.
- [x] **Add R1, then R2 with prerequisites R1 and I1; they work for students.** Tested.
- [x] **R cards survive a redeploy.**
  - The release step never runs the card seed. `remove_t5.js` only touches T5.
  - Pre-existing and harmless: `migrate_ladder.js` sets the unused `is_extension` flag on every card past ordinal 8 on each deploy. Nothing reads that flag, and the V, I and D cards already have it.
- [x] **Renaming and reordering work; a branch with cards can't be deleted or have its code changed.** Tested.
- [~] **Wrapping at 1366px and narrower widths, no horizontal scroll.** Yes from 700px up. Phones scroll sideways, by your decision.
- [x] **Migration:** creates and seeds only the new table; runs twice on a production copy with no change the second time; counts unchanged.
- [x] **Existing cards, branches, prerequisites and progress unchanged.**
  - The last test fingerprints every row it didn't create, before and after; they match.
  - The local database still has 46 checkpoints and no test users.
- [x] **The card drawer, card editor, personal IDE and team projects are untouched.** No changes to those files, and the full suite passes 79/79.

## Done differently from the brief

- The ladder editor keeps stacking branches instead of using columns (your choice).
- The student ladder uses CSS grid, not flex-wrap, and has no phone adjustment (your choice).
- The teacher progress grid still scrolls sideways (your choice).
  - New branches' columns appear after Data because they follow card order.
  - Moving a branch in the editor doesn't reorder the grid.
- Branch code C is refused as well as T (see Rules).
- Moving a card into a branch that isn't in the table is now refused. Before, any text was accepted.

## Left for you

- The restored production copy is still in the local Postgres as `newborn_swing_prodcopy`. It holds student data, so you may want it dropped once you've finished checking.
