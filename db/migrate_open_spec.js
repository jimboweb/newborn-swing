// Adds open specs: a problem mode ('open_spec') where students write a
// function spec with no teacher reference function, a partner asks
// questions and implements it, and the author checks the result — see
// briefs/open-spec-brief.md.
//
// Extends the spec-mode tables instead of adding parallel ones, so there is
// one spec entity. Plain additive changes plus two relaxed NOT NULLs; every
// existing spec-mode row keeps working unchanged.
require('dotenv').config();
const pool = require('./index');

async function migrate() {
  await pool.query(`
    -- What a spec belongs to. Only 'problem' exists today; team projects
    -- will add another context_type without restructuring. problem_id stays
    -- for spec mode's queries and its one-spec-per-student constraint.
    ALTER TABLE specs ADD COLUMN IF NOT EXISTS context_type TEXT NOT NULL DEFAULT 'problem';
    ALTER TABLE specs ADD COLUMN IF NOT EXISTS context_id INTEGER;
    UPDATE specs SET context_id = problem_id WHERE context_id IS NULL AND context_type = 'problem';
    ALTER TABLE specs ALTER COLUMN problem_id DROP NOT NULL;

    -- Open-spec fields. Spec-mode specs leave these empty: their function
    -- name and parameters come from the problem.
    ALTER TABLE specs ADD COLUMN IF NOT EXISTS function_name TEXT;
    ALTER TABLE specs ADD COLUMN IF NOT EXISTS params JSONB NOT NULL DEFAULT '[]'; -- [{name, type}]
    ALTER TABLE specs ADD COLUMN IF NOT EXISTS return_type TEXT;
    ALTER TABLE specs ADD COLUMN IF NOT EXISTS purpose TEXT;
    ALTER TABLE specs ADD COLUMN IF NOT EXISTS raises JSONB NOT NULL DEFAULT '[]'; -- [condition text]

    -- A frozen copy of the whole spec, examples included, taken on every
    -- edit, so a lock and an implementation point at exactly what they used.
    CREATE TABLE IF NOT EXISTS spec_versions (
      id          SERIAL PRIMARY KEY,
      spec_id     INTEGER NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
      version_no  INTEGER NOT NULL,
      snapshot    JSONB NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (spec_id, version_no)
    );
    ALTER TABLE specs ADD COLUMN IF NOT EXISTS current_version_id INTEGER REFERENCES spec_versions(id) ON DELETE SET NULL;

    -- Answered by editing the spec, never by a reply: resolution is
    -- 'spec_updated' or 'already_in_spec'.
    CREATE TABLE IF NOT EXISTS spec_questions (
      id                   SERIAL PRIMARY KEY,
      spec_id              INTEGER NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
      asker_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body                 TEXT NOT NULL,
      resolution           TEXT,
      answered_version_id  INTEGER REFERENCES spec_versions(id) ON DELETE SET NULL,
      created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      resolved_at          TIMESTAMPTZ
    );

    -- Implementers are assigned through implementation rows, so a spec can
    -- later have several, chosen by something other than a pairing round.
    ALTER TABLE implementations ALTER COLUMN pairing_id DROP NOT NULL;
    ALTER TABLE implementations ADD COLUMN IF NOT EXISTS spec_version_id INTEGER REFERENCES spec_versions(id);
    ALTER TABLE implementations ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;
    ALTER TABLE implementations ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ;

    -- The author's verdict on a submitted implementation. example_ord is the
    -- example's position in the locked version's snapshot; NULL is a
    -- general problem not tied to one example. kind is 'spec_problem' or
    -- 'implementation_problem'.
    CREATE TABLE IF NOT EXISTS check_marks (
      id                 SERIAL PRIMARY KEY,
      implementation_id  INTEGER NOT NULL REFERENCES implementations(id) ON DELETE CASCADE,
      example_ord        INTEGER,
      kind               TEXT NOT NULL,
      note               TEXT,
      marked_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS specs_context_idx ON specs (context_type, context_id);
    CREATE INDEX IF NOT EXISTS spec_versions_spec_idx ON spec_versions (spec_id);
    CREATE INDEX IF NOT EXISTS spec_questions_spec_idx ON spec_questions (spec_id);
    CREATE INDEX IF NOT EXISTS implementations_spec_idx ON implementations (spec_id);
    CREATE INDEX IF NOT EXISTS check_marks_impl_idx ON check_marks (implementation_id);
  `);
  console.log('Open spec migration done.');
}

migrate()
  .catch(err => { console.error(err.message); process.exit(1); })
  .finally(() => pool.end());
