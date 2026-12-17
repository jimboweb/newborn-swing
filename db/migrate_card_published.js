// Draft (unpublished) cards.
//
// Adds one column, checkpoints.published. Every existing card is published
// (the column's default), so students see no change from this migration. A
// card made in the ladder editor from now on starts as a draft
// (published = false) until the teacher publishes it.
//
// Students never see a draft card: it is left out of /cards, its card data,
// its "Try it" project and progress updates, and a published card that needs
// it doesn't show it under "Needs … first". It is left off the teacher's
// progress grid too.
//
// Nothing else is changed. Safe to run twice: ADD COLUMN IF NOT EXISTS, and an
// existing column (and every card's value in it) is left alone.
//
// Undo with migrate_card_published_down.js.
require('dotenv').config();
const pool = require('./index');

pool.query('ALTER TABLE checkpoints ADD COLUMN IF NOT EXISTS published BOOLEAN NOT NULL DEFAULT true')
  .then(() => console.log('Card published flag migration done.'))
  .catch(err => { console.error(err.message); process.exitCode = 1; })
  .finally(() => pool.end());
