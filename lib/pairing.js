// Round generation for spec exercises: decides who implements whose spec.
// Shared by spec mode (routes/specmode.js) and open specs
// (routes/openspec.js). It only creates pairings rows — what an assignment
// means (an implementation row, a lock, a check) is up to the caller.
const pool = require('../db');

// `authors` is every student whose spec can be handed out. A round only
// hands out work to authors who don't have an assignment yet — anyone paired
// in an earlier round keeps the spec they were given. Returns the new
// pairings rows (empty when there was nobody to pair).
async function generateRound(problemId, authors) {
  const prior = await pool.query(
    `SELECT spec_author_id, implementer_id FROM pairings WHERE problem_id = $1`, [problemId]
  );
  const alreadyAssigned = new Set(prior.rows.map(r => r.implementer_id));
  const newcomers = authors.filter(id => !alreadyAssigned.has(id));
  if (authors.length < 2 || !newcomers.length) return [];

  for (let i = newcomers.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [newcomers[i], newcomers[j]] = [newcomers[j], newcomers[i]];
  }
  const pairs = [];
  if (newcomers.length >= 2) {
    // Round-robin among the newcomers only: each implements the next
    // newcomer's spec, so every new spec gets exactly one implementer.
    // Directed pairings only — see brief's "out of scope:
    // reciprocal-pairing UI shortcut."
    for (let i = 0; i < newcomers.length; i++) {
      pairs.push({ author: newcomers[i], implementer: newcomers[(i + 1) % newcomers.length] });
    }
  } else {
    // A lone newcomer can't be cycled, so they get an existing spec —
    // whichever has been handed out the fewest times, ties broken randomly.
    const implementer = newcomers[0];
    const timesUsed = new Map(authors.map(id => [id, 0]));
    for (const r of prior.rows) {
      if (timesUsed.has(r.spec_author_id)) timesUsed.set(r.spec_author_id, timesUsed.get(r.spec_author_id) + 1);
    }
    const candidates = authors.filter(id => id !== implementer);
    const fewest = Math.min(...candidates.map(id => timesUsed.get(id)));
    const leastUsed = candidates.filter(id => timesUsed.get(id) === fewest);
    pairs.push({ author: leastUsed[Math.floor(Math.random() * leastUsed.length)], implementer });
  }

  const roundResult = await pool.query(
    `SELECT COALESCE(MAX(round), 0) + 1 AS next_round FROM pairings WHERE problem_id = $1`, [problemId]
  );
  const round = roundResult.rows[0].next_round;
  const created = [];
  for (const { author, implementer } of pairs) {
    const ins = await pool.query(
      `INSERT INTO pairings (problem_id, round, spec_author_id, implementer_id) VALUES ($1, $2, $3, $4) RETURNING *`,
      [problemId, round, author, implementer]
    );
    created.push(ins.rows[0]);
  }
  return created;
}

module.exports = { generateRound };
