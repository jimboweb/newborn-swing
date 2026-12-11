// Snapshots and commits for team projects.
// Commits, commit_files and blobs are never changed or deleted: undoing
// anything creates a new commit. blobs is the milestone 1 table, shared with
// site publishing and keyed by the same sha256 of the content.
const pool = require('../../db');
const { hashContent } = require('../publishedSites');
const { normalizeFileMap } = require('./files');

// Runs fn(client) in a transaction, or inside the caller's if one is given.
async function withClient(client, fn) {
  if (client) return fn(client);
  const own = await pool.connect();
  try {
    await own.query('BEGIN');
    const result = await fn(own);
    await own.query('COMMIT');
    return result;
  } catch (err) {
    await own.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    own.release();
  }
}

// Stores each file's content in blobs (an existing row with the same hash is
// reused, never rewritten) and returns [{ path, blob_hash }], sorted by path.
async function snapshotFiles(files, client) {
  const normalized = normalizeFileMap(files);
  const db = client || pool;
  const out = [];
  for (const path of Object.keys(normalized).sort()) {
    const content = normalized[path];
    const blob_hash = hashContent(content);
    await db.query('INSERT INTO blobs (hash, content) VALUES ($1, $2) ON CONFLICT (hash) DO NOTHING', [blob_hash, content]);
    out.push({ path, blob_hash });
  }
  return out;
}

// In one transaction (the caller's, if a client is passed): snapshots the
// files, inserts the commit and its commit_files, and returns the commit row.
// files is the commit's FULL snapshot, not a change list.
async function createCommit({ projectId, branchId, files, message = '', authorIds = [], parentIds = [] }, client) {
  return withClient(client, async (db) => {
    const snapshot = await snapshotFiles(files, db);
    const { rows: [commit] } = await db.query(
      `INSERT INTO commits (project_id, branch_id, parent_ids, author_ids, message)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [projectId, branchId, parentIds, authorIds, String(message)]
    );
    for (const f of snapshot) {
      await db.query('INSERT INTO commit_files (commit_id, path, blob_hash) VALUES ($1, $2, $3)', [commit.id, f.path, f.blob_hash]);
    }
    return commit;
  });
}

// { path: content } for a commit.
async function readCommitFiles(commitId, client) {
  const { rows } = await (client || pool).query(
    `SELECT cf.path, b.content FROM commit_files cf JOIN blobs b ON b.hash = cf.blob_hash
     WHERE cf.commit_id = $1 ORDER BY cf.path`,
    [commitId]
  );
  const files = {};
  for (const r of rows) files[r.path] = r.content;
  return files;
}

module.exports = { withClient, snapshotFiles, createCommit, readCommitFiles };
