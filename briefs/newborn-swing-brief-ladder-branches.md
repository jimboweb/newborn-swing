# Newborn Swing Brief: Add Branches in the Ladder Editor, and Wrap the Branch Layout

Dec 15, 2026

Two changes to the checkpoint card ladder:

1. **The ladder editor at `/admin/ladder` can create a new branch,** and rename and reorder branches. The first new branch will be **R (Restaurant Row)**, with cards R1 to R14.
2. **Branches wrap instead of scrolling sideways.** Wherever branches are laid out side by side (the ladder editor and the student-facing ladder or card drawer), they use `display: flex` with `flex-wrap: wrap`, so a branch that doesn't fit on the row wraps below the others. No horizontal scrolling anywhere.

Build only what this brief describes. **The existing data in the production database must not be lost or changed.** Students are using the ladder right now, so their progress and every existing card must come through untouched.

## 1. Protecting existing data

- If branches are currently hard-coded (for example a fixed list of Visual, Interactive and Data in the code), you may need a new table for branches. That's allowed, under the same rules as every earlier milestone:
  - **Additive only:** a new table and indexes, and seed rows **in the new table only** for the existing branches (trunk, Visual, Interactive, Data) with their current names, codes and order.
  - **No change to any existing table:** no `ALTER`, `UPDATE`, `DELETE`, `DROP` or `TRUNCATE` on cards, progress, ladder or any other existing table. Existing cards keep whatever value they use to say which branch they're in; the new table just describes those values.
  - Safe to run twice, a down migration that drops only the new table, and never editing an existing migration file.
- If branches are already stored as data and the editor just lacks the button, no migration is needed. Don't add one.
- If you believe an existing table must change, **stop** and explain why.
- **Test on a copy of production data** if there's a migration: restore a backup locally, run it twice, compare row counts with `scripts/table-counts.js`. I'll take a backup before deploying.
- **Testing rule:** test scripts may only create and delete records they created themselves.

## 2. Read first, then report before writing code

**Read:** how branches and cards are stored, the ladder editor, the card editor, the card seed data and how it's applied on deploy, the student-facing ladder and card drawer, and how prerequisites ("Needs first") are stored and checked across branches.

**Report, and wait for my go-ahead:**

1. Where the list of branches lives today (hard-coded, in the seed file, or in the database), and whether a migration is needed.
2. Every place branches are laid out side by side, for students and for the teacher.
3. Whether the ladder draws any lines or arrows between cards or branches that would break when branches wrap. If so, propose what to do.
4. Whether the card seed applied on deploy would overwrite or remove cards created in the editor, so a new branch's cards survive the next deploy.
5. The files you plan to change, and anything in this brief that conflicts with the code.

## 3. What to build

### Creating and managing branches (ladder editor)

- **New branch:** a code (one or two capital letters, e.g. `R`, unique, not `T`), a name (e.g. "Restaurant Row"), and a short description. It's added at the end of the branch order.
- **Rename** a branch and edit its description. The code can't be changed once the branch has cards, because card codes start with it.
- **Reorder** branches (for example up/down buttons). The order sets where each branch appears for students and in the editor.
- **No deleting** a branch that has any cards. An empty branch can be deleted.
- Adding cards to the new branch works exactly as adding cards to an existing branch does now, including prerequisites on cards in **other** branches. R2 needs R1 and I1, R14 needs R10 and I3, and so on.
- If branches have a color or icon in the student view, the new branch can choose one from the same set the existing branches use.

### Layout: wrap, don't scroll

- The container that holds the branches uses `display: flex; flex-wrap: wrap;` with a gap.
- Each branch column has a sensible minimum width so card titles stay readable (around 280px is a starting point; adjust to match the current look) and can grow to fill the row.
- On a Chromebook-sized screen (about 1366px wide), this should give roughly three branches per row, with the fourth wrapping below. On a narrow window, one per row.
- The trunk stays where it is. Only the branches wrap.
- No horizontal scrollbar on the ladder or the editor at any common width (from about 360px phones to wide monitors).
- Apply the same layout in the ladder editor and in every student-facing place that lays branches out side by side.

## 4. Do not touch, and out of scope

**Do not change:** the content of any existing card, students' progress or how it's recorded, the card drawer's behavior apart from its branch layout, team projects, publishing, listings, the preview, the menu data feature, the Python problems, or sign-in and sessions.

**Out of scope:** writing the R cards' content. I'll write every card myself in the card editor. Create no R cards as part of this work, except in tests that delete them afterwards.

## 5. Acceptance checks and report

- [ ] I can create branch R, "Restaurant Row", in the ladder editor, and it appears after the existing branches.
- [ ] I can add a card R1 to it, and R2 with prerequisites R1 and I1; the prerequisites work for students the same way as in other branches.
- [ ] R cards survive a redeploy (the card seed doesn't remove or overwrite them).
- [ ] Renaming and reordering branches works; a branch with cards can't be deleted, and its code can't be changed.
- [ ] At about 1366px wide, branches wrap onto a second row; at narrow widths, one per row; no horizontal scrolling at any width, for students or in the editor.
- [ ] If a migration was needed: it only creates the new table and seeds it; it runs twice on a copy of production data with no change the second time; row counts of every existing table are unchanged.
- [ ] Every existing card, its branch, its prerequisites, and every student's progress are unchanged.
- [ ] The card drawer, card editor, personal-project IDE and team projects work as before.

**Report back with** the files changed, the migration if any, the results of each check, and anything you did differently from this brief and why.
