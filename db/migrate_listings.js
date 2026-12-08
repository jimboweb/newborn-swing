// Adds restaurant listings (briefs/newborn-swing-brief-milestone-2-listings.md):
// directories of listings with teacher-defined fields, student listings that
// the teacher approves, and a seeded practice directory for the R cards.
//
// New tables only, plus seed rows in them. Nothing here alters, updates or
// deletes anything in an existing table (milestone 1's included). Every
// statement is IF NOT EXISTS, and the practice seed runs only in the same
// transaction that first creates the practice directory: practice listings
// have no project_id, so no unique key could stop a re-run from adding them
// again, and a practice field the teacher later removes must not come back on
// the next deploy. Undo with migrate_listings_down.js.
require('dotenv').config();
const pool = require('./index');

const PRACTICE_FIELDS = [
  { key: 'name', label: 'Restaurant name', type: 'text', required: true, help: 'The name people will see in the directory.' },
  { key: 'thumbnail', label: 'Thumbnail', type: 'image', required: false, help: 'A small picture of the restaurant or its food.' },
  { key: 'description', label: 'Description', type: 'long_text', required: false, help: 'A sentence or two about the restaurant.' },
  { key: 'cuisine', label: 'Cuisine', type: 'choice', required: false, help: 'The kind of food it serves.',
    choices: ['Italian', 'Mexican', 'Japanese', 'American', 'Indian'] },
];

// Thumbnails are left empty for the teacher to add from the practice
// directory's admin page. Curry Corner is the one meant to stay without one;
// Bella Notte is the one with no description.
const PRACTICE_RESTAURANTS = [
  { name: "Luigi's Trattoria", cuisine: 'Italian', slug: 'luigis-trattoria',
    description: 'Handmade pasta and wood-fired pizza, the way Luigi\'s grandmother made them.' },
  { name: 'Bella Notte', cuisine: 'Italian', slug: 'bella-notte' },
  { name: 'Pasta Palace', cuisine: 'Italian', slug: 'pasta-palace',
    description: 'Twelve kinds of pasta and a sauce for every one of them.' },
  { name: 'Casa Verde', cuisine: 'Mexican', slug: 'casa-verde',
    description: 'Fresh tortillas, green salsa and a sunny patio.' },
  { name: 'Taquería El Sol', cuisine: 'Mexican', slug: 'taqueria-el-sol',
    description: 'Street tacos, grilled corn and horchata.' },
  { name: 'Sakura Sushi', cuisine: 'Japanese', slug: 'sakura-sushi',
    description: 'Sushi rolls and warm ramen bowls.' },
  { name: 'Main Street Diner', cuisine: 'American', slug: 'main-street-diner',
    description: 'Pancakes all day, burgers after noon.' },
  { name: 'Curry Corner', cuisine: 'Indian', slug: 'curry-corner',
    description: 'Curries from mild to fiery, with fresh naan.' },
];

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS listing_directories (
        id          SERIAL PRIMARY KEY,
        name        TEXT NOT NULL,
        public_slug TEXT NOT NULL,
        is_practice BOOLEAN NOT NULL DEFAULT false,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS listing_directories_slug_idx ON listing_directories (public_slug);

      CREATE TABLE IF NOT EXISTS listing_fields (
        id           SERIAL PRIMARY KEY,
        directory_id INTEGER NOT NULL REFERENCES listing_directories(id) ON DELETE CASCADE,
        position     INTEGER NOT NULL DEFAULT 0,
        key          TEXT NOT NULL,
        label        TEXT NOT NULL,
        type         TEXT NOT NULL CHECK (type IN ('text', 'long_text', 'image', 'choice')),
        choices      TEXT[] NOT NULL DEFAULT '{}',
        required     BOOLEAN NOT NULL DEFAULT false,
        help         TEXT,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS listing_fields_key_idx ON listing_fields (directory_id, key);

      -- values: the latest draft or submitted version. approved_values: what
      -- the public sees. user_id and project_id are null for practice listings.
      CREATE TABLE IF NOT EXISTS listings (
        id                SERIAL PRIMARY KEY,
        directory_id      INTEGER NOT NULL REFERENCES listing_directories(id) ON DELETE CASCADE,
        user_id           INTEGER REFERENCES users(id) ON DELETE CASCADE,
        project_id        INTEGER REFERENCES projects(id) ON DELETE CASCADE,
        status            TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'approved', 'declined')),
        values            JSONB NOT NULL DEFAULT '{}',
        approved_values   JSONB,
        first_approved_at TIMESTAMPTZ,
        approved_at       TIMESTAMPTZ,
        submitted_at      TIMESTAMPTZ,
        decline_note      TEXT,
        decided_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
        hidden            BOOLEAN NOT NULL DEFAULT false,
        created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS listings_project_idx ON listings (directory_id, project_id);
      CREATE INDEX IF NOT EXISTS listings_directory_idx ON listings (directory_id, first_approved_at);
    `);

    const { rows: created } = await client.query(
      `INSERT INTO listing_directories (name, public_slug, is_practice)
       VALUES ('Practice restaurants', 'practice', true)
       ON CONFLICT (public_slug) DO NOTHING
       RETURNING id`
    );

    if (created.length) {
      const directoryId = created[0].id;
      for (const [i, f] of PRACTICE_FIELDS.entries()) {
        await client.query(
          `INSERT INTO listing_fields (directory_id, position, key, label, type, choices, required, help)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (directory_id, key) DO NOTHING`,
          [directoryId, i, f.key, f.label, f.type, f.choices || [], f.required, f.help]
        );
      }
      for (const [i, r] of PRACTICE_RESTAURANTS.entries()) {
        const values = { name: r.name, cuisine: r.cuisine, url: `https://example.com/${r.slug}` };
        if (r.description) values.description = r.description;
        // Staggered a minute apart so the data address has a fixed order.
        await client.query(
          `INSERT INTO listings (directory_id, status, values, approved_values,
                                 first_approved_at, approved_at, submitted_at)
           VALUES ($1, 'approved', $2, $2,
                   TIMESTAMPTZ '2026-12-01 12:00:00+00' + ($3 || ' minutes')::interval,
                   TIMESTAMPTZ '2026-12-01 12:00:00+00' + ($3 || ' minutes')::interval,
                   TIMESTAMPTZ '2026-12-01 12:00:00+00' + ($3 || ' minutes')::interval)`,
          [directoryId, JSON.stringify(values), String(i)]
        );
      }
      console.log(`  Seeded the practice directory with ${PRACTICE_RESTAURANTS.length} restaurants.`);
    }

    await client.query('COMMIT');
    console.log('Listings migration done.');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

migrate()
  .catch(err => { console.error(err.message); process.exit(1); })
  .finally(() => pool.end());
