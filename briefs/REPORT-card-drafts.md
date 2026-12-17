# Report: Draft (Unpublished) Cards

Dec 17, 2026

You can now work on a card without students seeing it. New cards start as **drafts**, and any card can be published or unpublished from the ladder editor or the card editor. Live on Heroku as release v100 (commit 535e153). Production backup b103 was taken just before the deploy.

You decided these points before I started:

1. **New cards are drafts** until you publish them.
2. **Draft cards stay off the progress grid.**
3. **Published cards can be unpublished.** This is mainly for the Restaurant Row (R) cards, which are visible but which no student has started.
4. **No private edits to visible cards.** Hiding edits to a card students can already see wasn't needed, so only whole cards are hidden.
5. **Numbering:** a draft keeps its code, so students could see a gap such as T3 followed by T5. That's acceptable, because you won't put a draft between two published cards.

## 1. How to use it

- **Add a card:** in the ladder editor, "+ Add" makes the new card a draft. Its row has a dashed amber outline and a **Draft · Publish** button.
- **Publish:** click **Draft · Publish**, either on the card's ladder row or in the card editor's header. Students see the card straight away.
- **Unpublish:** click **Unpublish** in the ladder editor, or **Published · Unpublish** in the card editor.
  - First it asks you to confirm and says how many students have progress on the card.
  - Their progress isn't deleted, and it comes back when you publish again.
- **Your card page:** you see draft cards with a **Draft** tag, so you can read them and use "Try it".
- **Warning:** a published card that needs a draft card shows **⚠ needs a draft**. Students won't see that prerequisite until you publish the draft. In the prerequisite picker, draft cards are marked "(draft)".

## 2. What students can't do with a draft card

The server enforces every point below, and each one answers "not found":

- see it in the card list or in search;
- open its card, including from the IDE's card drawer;
- start a "Try it" project from it;
- change their progress on it.

Students also don't see a draft card listed under another card's "Needs … first", and a draft card isn't a column on your class progress grid.

## 3. Files changed or added

| File | What changed |
| --- | --- |
| `db/migrate_card_published.js` (new) | Adds `checkpoints.published` (boolean, default true). Safe to run more than once. Runs in the Procfile release step. |
| `db/migrate_card_published_down.js` (new) | Removes the column. Run by hand only, to roll back. |
| `Procfile` | Runs the new migration on each deploy. |
| `routes/admin.js` | New cards start as drafts. New `POST /admin/ladder/:id/publish` (teacher only). The ladder editor gets each card's student progress count, and the card editor gets its publish status. |
| `routes/cards.js` | Students' card list, prerequisites and card data leave out drafts. You still see them. |
| `routes/projects.js` | "Try it" refuses draft cards for students. |
| `routes/progress.js` | Students can't record progress on a draft card. |
| `routes/classes.js` | The progress grid leaves out draft cards. |
| `views/admin-ladder.ejs` | Draft styling, the Publish and Unpublish buttons, the unpublish confirmation, the "needs a draft" warning, and "(draft)" in the prerequisite picker. |
| `views/admin-card-edit.ejs` | The Publish and Unpublish button in the header. |
| `views/cards.ejs` | The Draft tag on your card page. |
| `test/card-drafts.test.js` (new) | 7 tests for this feature. |
| `test/ladder-branches.test.js` | Its helper now publishes the cards it creates, because those tests check what students see. |

## 4. Testing

- **Automated:** all 101 tests pass, 7 of them new. They cover:
  - new cards starting as drafts;
  - each way a student could reach a draft card;
  - you still seeing everything;
  - progress surviving unpublish and publish again;
  - the progress grid;
  - hidden draft prerequisites;
  - the publish route's checks.

  They ran on the local database with their own users, branch, cards and class, and deleted them afterwards. A fingerprint check confirmed that no existing card, prerequisite or progress row changed.
- **Browser:** checked in Chrome on a temporary local server that used only its own records:
  - the ladder editor's draft styling and buttons, and the warning;
  - your Draft tag;
  - a student not seeing the draft card or its prerequisite link;
  - the card editor's button.

  There were no console errors.
- **Backups:** the local database was backed up before the migration was run locally. Production backup b103 was taken before the deploy.
- **After the deploy:**
  - All 58 production cards are still published, so nothing changed for students.
  - The home page loads, `/cards` sends a signed-out visitor to sign in, and `/admin/ladder` refuses anyone but the teacher.

## 5. Your next step

The R cards are still published. To hide them, open the ladder editor on the live site and click **Unpublish** on each R card. Click **Publish** when they're ready.
