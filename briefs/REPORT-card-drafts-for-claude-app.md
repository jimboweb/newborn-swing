# Newborn Swing: Draft (Unpublished) Cards Report

Dec 17, 2026. Written to give the Claude app the context it needs for later briefs.

**Status:** deployed to Heroku (commit 535e153) on 2026-12-17. Backup b103 was taken first.

## Why
The teacher wanted to work on cards, mainly the new Restaurant Row (R) cards, without students seeing them. The R cards are already visible on production, but no student has started them.

## The teacher's decisions
- New cards start as drafts until the teacher publishes them.
- Draft cards are left off the teacher's progress grid.
- A published card can be unpublished.
- Not needed: private edits to a card students can already see, where students would keep the old version until the edit is published. Only whole cards are hidden.
- Numbering: a draft keeps its code, so students could see a gap such as T3 followed by T5. Accepted, because the teacher won't put a draft between two published cards.

## How it works
- **Data:** a new column, `checkpoints.published` (boolean, not null, default true). Every existing card stays published, so the migration changes nothing students see.
- **New cards:** made with "+ Add" in the ladder editor, they start with `published = false`.
- **Ladder editor:**
  - Draft rows have a dashed amber outline and a "Draft · Publish" button; published rows have an "Unpublish" button.
  - Unpublishing asks for confirmation and says how many students have progress on the card.
  - A published card that needs a draft card shows "⚠ needs a draft". Hovering explains that students won't see that prerequisite.
  - The prerequisite picker marks draft cards "(draft)".
- **Card editor:** a "Draft · Publish" / "Published · Unpublish" button in the header.
- **Card page (`/cards`):** the teacher sees draft cards with a Draft tag and can open them and use "Try it". Students never see draft cards.
- **What students can't do with a draft card**, enforced on the server; each answers "not found":
  - see it in the `/cards` list or search;
  - get its card data (`/cards/data/:code`, also used by the IDE's card drawer);
  - open "Try it" (`/projects/try/:code`);
  - update their progress on it (`PATCH /api/progress/:code`).
- **Prerequisites:** students don't see a draft card under another card's "Needs … first".
- **Progress grid:** draft cards aren't columns on the teacher's class grid.
- **Unpublishing a card students have worked on:** their progress is kept and shows again when the card is published.
- **New route:** `POST /admin/ladder/:id/publish` with `{ "published": true | false }`, teacher only.

## Files
- **New:**
  - `db/migrate_card_published.js`: adds the column; safe to run twice; added to the Procfile release step.
  - `db/migrate_card_published_down.js`: drops the column; run by hand only.
  - `test/card-drafts.test.js`: 7 tests.
- **Changed:**
  - `routes/admin.js`: new cards are drafts, the publish route, progress counts in the ladder editor, and the status in the card editor.
  - `routes/cards.js`, `routes/projects.js`, `routes/progress.js`: drafts are hidden from students.
  - `routes/classes.js`: drafts are left off the progress grid.
  - `views/admin-ladder.ejs`, `views/admin-card-edit.ejs`, `views/cards.ejs`: the buttons, tags and warnings.
  - `Procfile`: runs the new migration.
  - `test/ladder-branches.test.js`: its helper now publishes the cards it creates, because those tests check what students see.

## Testing
- **Automated:** all 101 tests pass (94 earlier, 7 new). They run on the local database with their own users, branch, cards and class, and delete them afterwards. A fingerprint check confirms no existing card, prerequisite or progress row changed.
- **Browser:** checked in Chrome on a temporary local server that used only its own records:
  - the ladder editor's draft styling, Publish and Unpublish, and the "needs a draft" warning;
  - the teacher's Draft tag on the card page;
  - students not seeing the draft card or its prerequisite link;
  - the card editor's Publish button.
- **Backup:** the local database was backed up before the migration was run.

## After deploying
- Existing cards, including the R cards, will still be published. To hide the R cards, the teacher clicks **Unpublish** on each one in the ladder editor, then **Publish** when they're ready.
- A production backup should be taken before the deploy.
