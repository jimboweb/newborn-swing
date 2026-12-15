// Ladder branches (the ladder_branches table, db/migrate_ladder_branches.js).
//
// A branch's key is the value its cards store in checkpoints.branch. It's set
// once when the branch is made and never changes, so renaming, recoding or
// reordering a branch never touches a card. The trunk is fixed: it can't be
// renamed, moved or deleted.
const pool = require('../db');

const TRUNK = 'trunk';
const NAME_MAX = 40;
const DESCRIPTION_MAX = 200;

class BranchError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Every branch, trunk first, then in the order the teacher set.
async function listBranches(db = pool) {
  const { rows } = await db.query(`
    SELECT b.key, b.code, b.name, b.description, b.position, b.ordinal_base,
           (SELECT COUNT(*)::int FROM checkpoints cp WHERE cp.branch = b.key) AS card_count
    FROM ladder_branches b
    ORDER BY (b.key = 'trunk') DESC, b.position, b.key`);
  return rows;
}

// One or two capital letters. T is the trunk's; C is refused because
// db/seed_trunk.js deletes every card whose code is C and a digit (the old
// C01 to C12 cards), so a C branch would lose its cards if it were run.
function checkCode(raw) {
  const code = String(raw ?? '').trim();
  if (!/^[A-Z]{1,2}$/.test(code)) throw new BranchError(400, 'A branch code is one or two capital letters, like R.');
  if (code === 'T') throw new BranchError(400, 'T is the trunk\'s code.');
  if (code === 'C') throw new BranchError(400, 'C can\'t be used: the card seed script deletes cards whose code is C and a number.');
  return code;
}

function checkName(raw) {
  const name = String(raw ?? '').trim();
  if (!name) throw new BranchError(400, 'A branch needs a name.');
  if (name.length > NAME_MAX) throw new BranchError(400, `A branch name is at most ${NAME_MAX} characters.`);
  return name;
}

function checkDescription(raw) {
  const description = String(raw ?? '').trim();
  if (description.length > DESCRIPTION_MAX) throw new BranchError(400, `A description is at most ${DESCRIPTION_MAX} characters.`);
  return description;
}

// The key a new branch's cards will store: its name in lowercase words
// ("restaurant-row"), made unique if another branch already has it.
async function newKey(client, name, code) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || code.toLowerCase();
  for (let n = 1; ; n++) {
    const key = n === 1 ? slug : `${slug}-${n}`;
    const { rows } = await client.query('SELECT 1 FROM ladder_branches WHERE key = $1', [key]);
    const used = await client.query('SELECT 1 FROM checkpoints WHERE branch = $1 LIMIT 1', [key]);
    if (!rows.length && !used.rows.length) return key;
  }
}

async function codeTaken(client, code, exceptKey) {
  const { rows } = await client.query(
    'SELECT 1 FROM ladder_branches WHERE UPPER(code) = UPPER($1) AND key <> $2', [code, exceptKey || '']);
  return rows.length > 0;
}

async function inTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Branch changes are rare; one at a time keeps positions and codes consistent.
    await client.query('LOCK TABLE ladder_branches IN SHARE ROW EXCLUSIVE MODE');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') throw new BranchError(409, 'That code is already used by another branch.');
    throw err;
  } finally {
    client.release();
  }
}

async function lockBranch(client, key) {
  const { rows: [b] } = await client.query('SELECT * FROM ladder_branches WHERE key = $1 FOR UPDATE', [key]);
  if (!b) throw new BranchError(404, 'Branch not found.');
  return b;
}

const cardCount = async (client, key) =>
  (await client.query('SELECT COUNT(*)::int AS n FROM checkpoints WHERE branch = $1', [key])).rows[0].n;

// Adds a branch at the end of the order. Its cards get the next free
// card-order range after every other branch's.
async function createBranch({ code, name, description }) {
  code = checkCode(code);
  name = checkName(name);
  description = checkDescription(description);
  return inTransaction(async client => {
    if (await codeTaken(client, code)) throw new BranchError(409, `${code} is already used by another branch.`);
    const key = await newKey(client, name, code);
    const { rows: [m] } = await client.query(`
      SELECT COALESCE(MAX(position), 0) + 1 AS position, COALESCE(MAX(ordinal_base), 0) + 1000 AS base
      FROM ladder_branches`);
    // Past any card already numbered there, so the new range is empty.
    const { rows: [o] } = await client.query('SELECT COALESCE(MAX(ordinal), 0) AS max FROM checkpoints');
    const base = Math.max(m.base, Math.ceil((Number(o.max) + 1) / 1000) * 1000);
    const { rows: [b] } = await client.query(`
      INSERT INTO ladder_branches (key, code, name, description, position, ordinal_base)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [key, code, name, description, m.position, base]);
    return b;
  });
}

// Renames a branch or changes its description. The code can change only
// while the branch has no cards, because card codes start with it.
async function updateBranch(key, { name, code, description }) {
  if (key === TRUNK) throw new BranchError(400, 'The trunk can\'t be changed.');
  return inTransaction(async client => {
    const b = await lockBranch(client, key);
    const fields = [];
    const vals = [];
    if (name !== undefined) fields.push(`name = $${vals.push(checkName(name))}`);
    if (description !== undefined) fields.push(`description = $${vals.push(checkDescription(description))}`);
    if (code !== undefined) {
      const next = checkCode(code);
      if (next !== b.code) {
        if (await cardCount(client, key)) {
          throw new BranchError(409, 'The code can\'t change once the branch has cards, because their codes start with it.');
        }
        if (await codeTaken(client, next, key)) throw new BranchError(409, `${next} is already used by another branch.`);
        fields.push(`code = $${vals.push(next)}`);
      }
    }
    if (!fields.length) return b;
    vals.push(key);
    const { rows: [updated] } = await client.query(
      `UPDATE ladder_branches SET ${fields.join(', ')} WHERE key = $${vals.length} RETURNING *`, vals);
    return updated;
  });
}

// Swaps a branch with its neighbour above or below. The trunk stays first.
async function moveBranch(key, direction) {
  if (key === TRUNK) throw new BranchError(400, 'The trunk stays at the top.');
  if (direction !== 'up' && direction !== 'down') throw new BranchError(400, 'Move up or down.');
  return inTransaction(async client => {
    await lockBranch(client, key);
    const { rows } = await client.query(
      `SELECT key, position FROM ladder_branches WHERE key <> 'trunk' ORDER BY position, key FOR UPDATE`);
    const i = rows.findIndex(r => r.key === key);
    const j = direction === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= rows.length) return { moved: false };
    [rows[i], rows[j]] = [rows[j], rows[i]];
    // Renumber 1..n, which also repairs any equal positions.
    for (let n = 0; n < rows.length; n++) {
      await client.query('UPDATE ladder_branches SET position = $1 WHERE key = $2', [n + 1, rows[n].key]);
    }
    return { moved: true };
  });
}

// Only an empty branch can be deleted.
async function deleteBranch(key) {
  if (key === TRUNK) throw new BranchError(400, 'The trunk can\'t be deleted.');
  return inTransaction(async client => {
    await lockBranch(client, key);
    const n = await cardCount(client, key);
    if (n) throw new BranchError(409, `This branch has ${n} card${n === 1 ? '' : 's'}. Move or delete them first.`);
    await client.query('DELETE FROM ladder_branches WHERE key = $1', [key]);
    return { deleted: true };
  });
}

// For a card being added to or moved into a branch: the branch row, locked
// against deletion or a code change until the caller's transaction ends.
async function branchForCard(client, key) {
  const { rows: [b] } = await client.query('SELECT * FROM ladder_branches WHERE key = $1 FOR SHARE', [key]);
  if (!b) throw new BranchError(400, 'That branch doesn\'t exist.');
  return b;
}

module.exports = {
  TRUNK, BranchError,
  listBranches, createBranch, updateBranch, moveBranch, deleteBranch, branchForCard, checkCode,
};
