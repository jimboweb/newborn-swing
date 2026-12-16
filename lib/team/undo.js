// Undo a merged pull request, for the teacher
// (briefs/newborn-swing-brief-milestone-7-tasks-undo.md, section 3).
//
// Undo takes back exactly what one pull request changed in main and keeps
// everything merged since, by making a NEW commit on main. Nothing is ever
// rewritten: commits stay, the pull request stays 'merged', and no one's
// working files change (they get the undo by pulling, like any change).
//
//   before = main's files just before the merge
//   after  = main's files right after it (merged_commit_id)
//   result = mergeFiles(base = after, ours = main's current head, theirs = before)
//
// A result with conflicts is never committed (the rule from milestones 5
// and 6): the undo is refused and nothing at all is written.
const pool = require('../../db');
const { withClient, createCommit, readCommitFiles } = require('./store');
const { mergeFiles } = require('./merge');
const { TeamError } = require('./setup');
const { TeamForbidden, ancestorIds, changedFiles } = require('./branch');
const { reviewAccess } = require('./review');

const UNDO_CONFLICT = "Later changes overlap this one. Undo can't be done automatically.";
const UNDO_MAIN_MOVED = 'Main changed while you were looking. Look again.';

function undoError(message, code, extra = {}) {
  const err = new TeamError(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

// The commit holding main's files just before this pull request was merged.
//   Merge commit: its first parent (merging always puts main's head first).
//   Fast-forward: merged_commit_id is the pull request's own head, and the
//   merge only happened because main's head equalled its base_commit_id.
async function commitBeforeMerge(pr, db = pool) {
  if (pr.status !== 'merged' || !pr.merged_commit_id) throw undoError('Only a merged pull request can be undone.', 'conflict');
  if (pr.merged_commit_id === pr.head_commit_id) {
    if (!pr.base_commit_id) return null;
    // A safety check: a fast-forward's base is always an ancestor of its head.
    if (!(await ancestorIds(pr.merged_commit_id, db)).has(pr.base_commit_id)) {
      throw undoError("This pull request's history doesn't look like a merge, so it can't be undone.", 'conflict');
    }
    return pr.base_commit_id;
  }
  const { rows: [merged] } = await db.query('SELECT parent_ids FROM commits WHERE id = $1', [pr.merged_commit_id]);
  if (!merged || !merged.parent_ids.length) {
    throw undoError("This pull request's history doesn't look like a merge, so it can't be undone.", 'conflict');
  }
  return merged.parent_ids[0];
}

// Pull request ids on a project that have been undone.
async function undonePrIds(projectId, db = pool) {
  const { rows } = await db.query(
    "SELECT DISTINCT pr_id FROM team_events WHERE project_id = $1 AND type = 'pr_undone' AND pr_id IS NOT NULL", [projectId]);
  return new Set(rows.map(r => r.pr_id));
}

async function isUndone(projectId, prId, db = pool) {
  const { rows } = await db.query(
    "SELECT 1 FROM team_events WHERE project_id = $1 AND type = 'pr_undone' AND pr_id = $2 LIMIT 1", [projectId, prId]);
  return rows.length > 0;
}

// Why this pull request can't be undone by this caller, or null.
function undoBlock(access, pr, undone) {
  if (!access || !access.isTeacher) return 'Only the teacher can undo a change.';
  if (pr.status !== 'merged') return 'Only a merged pull request can be undone.';
  if (undone) return 'This change was already undone.';
  return null;
}

// What undoing would do to main right now, computed in memory only:
//   { mainHead, conflicts: [paths], files (null with conflicts), changes }
// changes are main's current files against the undone files, for the diff.
async function computeUndo(pr, main, db) {
  const beforeId = await commitBeforeMerge(pr, db);
  // One at a time: db may be a transaction's client, which runs one query at once.
  const before = beforeId ? await readCommitFiles(beforeId, db) : {};
  const after = await readCommitFiles(pr.merged_commit_id, db);
  const current = main.head_commit_id ? await readCommitFiles(main.head_commit_id, db) : {};
  const { files, conflicts } = mergeFiles(after, current, before);
  if (conflicts.length) {
    return { mainHead: main.head_commit_id, conflicts: conflicts.map(c => c.path).sort(), files: null, changes: [] };
  }
  return { mainHead: main.head_commit_id, conflicts: [], files, changes: changedFiles(current, files) };
}

async function lockedMain(db, projectId, forUpdate) {
  const { rows: [main] } = await db.query(
    `SELECT b.* FROM branches b JOIN team_projects p ON p.main_branch_id = b.id WHERE p.id = $1${forUpdate ? ' FOR UPDATE OF b' : ''}`,
    [projectId]);
  if (!main) throw undoError('Team project not found.', 'not_found');
  return main;
}

async function loadPr(db, projectId, prId, forUpdate) {
  const { rows: [pr] } = await db.query(
    `SELECT * FROM pull_requests WHERE id = $1 AND project_id = $2${forUpdate ? ' FOR UPDATE' : ''}`, [prId, projectId]);
  if (!pr) throw undoError('Pull request not found.', 'not_found');
  return pr;
}

// For the confirmation dialog. Writes nothing.
async function undoPreview({ projectId, prId, user }) {
  const access = await reviewAccess(projectId, user);
  if (!access) throw undoError('Team project not found.', 'not_found');
  if (!access.isTeacher) throw new TeamForbidden('Only the teacher can undo a change.');
  const pr = await loadPr(pool, projectId, prId, false);
  const block = undoBlock(access, pr, await isUndone(projectId, pr.id));
  if (block) throw undoError(block, 'conflict');
  const main = await lockedMain(pool, projectId, false);
  const result = await computeUndo(pr, main, pool);
  return { mainHead: result.mainHead, conflicts: result.conflicts, changes: result.changes, title: pr.message };
}

// Undo, in one transaction. mainHeadSeen is main's head when the dialog
// opened: if main moved since, the undo is refused (code 'stale') and the
// dialog reloads. A conflict is refused with code 'undo_conflict' and the
// file names, and nothing is written.
async function undoPullRequest({ projectId, prId, user, mainHeadSeen }) {
  return withClient(null, async (db) => {
    const access = await reviewAccess(projectId, user, db);
    if (!access) throw undoError('Team project not found.', 'not_found');
    if (!access.isTeacher) throw new TeamForbidden('Only the teacher can undo a change.');
    // Main's branch first, as merging does; then the pull request.
    const main = await lockedMain(db, projectId, true);
    const pr = await loadPr(db, projectId, prId, true);
    const block = undoBlock(access, pr, await isUndone(projectId, pr.id, db));
    if (block) throw undoError(block, 'conflict');
    if (mainHeadSeen == null || Number(mainHeadSeen) !== main.head_commit_id) throw undoError(UNDO_MAIN_MOVED, 'stale');

    const result = await computeUndo(pr, main, db);
    if (result.conflicts.length) throw undoError(UNDO_CONFLICT, 'undo_conflict', { paths: result.conflicts });

    const commit = await createCommit({
      projectId, branchId: main.id, files: result.files,
      message: `Undo pull request #${pr.id}: ${pr.message}`,
      authorIds: [user.id],
      parentIds: main.head_commit_id ? [main.head_commit_id] : [],
    }, db);
    await db.query('UPDATE branches SET head_commit_id = $2, pushed_commit_id = $2 WHERE id = $1', [main.id, commit.id]);
    const { rows: [author] } = await db.query('SELECT name FROM users WHERE id = $1', [pr.author_id]);
    await db.query(
      'INSERT INTO team_events (project_id, actor_id, type, pr_id, commit_id, data) VALUES ($1, $2, $3, $4, $5, $6)',
      [projectId, user.id, 'pr_undone', pr.id, commit.id, {
        title: pr.message, pr_author_id: pr.author_id, pr_author: author ? author.name : null,
        undone_commit_id: pr.merged_commit_id, files: result.changes.map(c => ({ path: c.path, status: c.status })),
      }]);
    return { undoCommitId: commit.id };
  });
}

module.exports = {
  UNDO_CONFLICT, UNDO_MAIN_MOVED,
  commitBeforeMerge, undonePrIds, isUndone, undoBlock, undoPreview, undoPullRequest,
};
