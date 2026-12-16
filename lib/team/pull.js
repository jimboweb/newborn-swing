// Pull and conflicts (briefs/newborn-swing-brief-milestone-6-pull-conflicts.md).
//
// Pull merges main into the caller's own branch:
//   base   = the files of the branch's base_commit_id
//   ours   = the branch's current working files (unproposed edits included)
//   theirs = the files of main's current head
//
// The most important rules (brief section 1):
//   1. A conflicted result is never written. Working files change only when
//      the merge is clean, or when every conflict has been resolved and
//      submitted. mergeFiles leaves conflicted paths out of its files, so
//      writing its result as-is would delete them.
//   2. Nothing the student typed is lost: their working files are "ours".
//   3. No <<<<<<< markers, anywhere: mergeFiles never makes them, and the
//      conflict screen rebuilds files from its chunks and the choices.
//
// No pull ever creates a commit; the student's next Propose records the merge
// (two parents). Like branch.js, every function finds the branch from
// (projectId, userId), so a student can only ever pull their own branch.
const crypto = require('crypto');
const pool = require('../../db');
const { withClient, readCommitFiles } = require('./store');
const { mergeFiles } = require('./merge');
const { normalizeFileMap, normalizeContent, has, MAX_FILE_CHARS } = require('./files');
const { TeamError } = require('./setup');
const { TeamForbidden, READ_ONLY_TEXT, readOnlyReason, readWorkingFiles, ancestorIds } = require('./branch');

const RESTART_MAIN = 'Main changed while you were resolving. Starting again with the new version.';
const RESTART_FILES = 'Your files changed while you were resolving (maybe in another tab). Starting again.';

function pullError(message, code) {
  const err = new TeamError(message);
  err.code = code;
  return err;
}

async function mainBranch(projectId, db = pool) {
  const { rows: [main] } = await db.query(
    'SELECT b.* FROM branches b JOIN team_projects p ON p.main_branch_id = b.id WHERE p.id = $1', [projectId]
  );
  return main || null;
}

// ── "Main has N new changes" (section 4) ──

// Merged pull requests whose merged commit isn't the branch's base or one of
// its ancestors, and undo commits likewise: the changes on main this branch
// hasn't pulled yet, oldest first.
// Returns { behind, mainHead, count, list: [{ id, title, author, mine, undo? }] }.
async function newChanges(ctx, db = pool) {
  const branch = ctx.branch;
  const main = await mainBranch(ctx.project.id, db);
  if (!branch || !main || !main.head_commit_id || main.head_commit_id === branch.base_commit_id) {
    return { behind: false, mainHead: main ? main.head_commit_id : null, count: 0, list: [] };
  }
  const pulled = await ancestorIds(branch.base_commit_id, db);
  const { rows } = await db.query(`
    SELECT pr.id, pr.message, pr.author_id, pr.merged_commit_id, pr.updated_at, u.name, u.role
    FROM pull_requests pr LEFT JOIN users u ON u.id = pr.author_id
    WHERE pr.project_id = $1 AND pr.status = 'merged' AND pr.merged_commit_id IS NOT NULL
    ORDER BY pr.updated_at, pr.id`, [ctx.project.id]);
  const merged = rows.filter(r => !pulled.has(r.merged_commit_id)).map(r => ({
    id: r.id,
    title: r.message,
    author: r.role === 'teacher' ? 'Teacher' : (r.name || 'Someone'),
    mine: r.author_id === ctx.userId,
    at: r.updated_at,
  }));
  // Milestone 7: an undo is a change on main too. Its commit isn't a pull
  // request, so undo commits not in the branch's history are counted here.
  const { rows: undos } = await db.query(`
    SELECT e.commit_id, e.pr_id, e.data->>'title' AS title, e.created_at
    FROM team_events e WHERE e.project_id = $1 AND e.type = 'pr_undone' AND e.commit_id IS NOT NULL`, [ctx.project.id]);
  const undone = undos.filter(u => !pulled.has(u.commit_id)).map(u => ({
    id: u.pr_id,
    title: `Teacher undid '${u.title || ''}'`,
    author: null,
    mine: false,
    undo: true,
    at: u.created_at,
  }));
  const list = [...merged, ...undone]
    .sort((a, b) => new Date(a.at) - new Date(b.at))
    .map(({ at, ...c }) => c);
  return { behind: true, mainHead: main.head_commit_id, count: list.length, list };
}

// ── Pulling ──

// A fingerprint of the branch's base and working files, so a submit can tell
// whether anything changed since its pull started (section 6, step 2).
function workingToken(baseCommitId, files) {
  const entries = Object.keys(files).sort().map(p => [p, normalizeContent(files[p])]);
  return crypto.createHash('sha256').update(JSON.stringify([baseCommitId || null, entries])).digest('hex');
}

// Locks the caller's own branch (the same lock Propose takes) and checks they
// can edit it. Removed and reviewer-only members can't pull.
async function lockOwnBranch(db, projectId, userId) {
  const { rows: [branch] } = await db.query(
    'SELECT * FROM branches WHERE project_id = $1 AND owner_user_id = $2 FOR UPDATE', [projectId, userId]
  );
  const { rows: [member] } = await db.query(
    'SELECT roles, removed_at FROM team_project_members WHERE project_id = $1 AND user_id = $2', [projectId, userId]
  );
  if (!member) throw new TeamForbidden("You're not on this team.");
  const reason = readOnlyReason({ roles: member.roles, removed: !!member.removed_at, branch });
  if (reason) throw new TeamForbidden(READ_ONLY_TEXT[reason]);
  return branch;
}

// The three sides of the pull and mergeFiles' answer, read inside the lock.
async function computePull(db, branch, main) {
  const base = branch.base_commit_id ? await readCommitFiles(branch.base_commit_id, db) : {};
  const ours = await readWorkingFiles(branch.id, db);
  const theirs = await readCommitFiles(main.head_commit_id, db);
  const merged = mergeFiles(base, ours, theirs);
  return { ours, ...merged };
}

// Makes the branch's working files exactly `files`: deletes paths that are
// gone, inserts new ones, updates changed ones. Untouched files keep their
// updated_at.
async function writeWorkingFiles(db, branchId, current, files) {
  for (const path of Object.keys(current)) {
    if (!has(files, path)) await db.query('DELETE FROM working_files WHERE branch_id = $1 AND path = $2', [branchId, path]);
  }
  for (const path of Object.keys(files)) {
    if (!has(current, path)) {
      await db.query('INSERT INTO working_files (branch_id, path, content) VALUES ($1, $2, $3)', [branchId, path, files[path]]);
    } else if (normalizeContent(current[path]) !== files[path]) {
      await db.query('UPDATE working_files SET content = $3, updated_at = NOW() WHERE branch_id = $1 AND path = $2', [branchId, path, files[path]]);
    }
  }
}

function checkFiles(files) {
  try { return normalizeFileMap(files); } catch (e) { throw new TeamError(e.message); }
}

async function finishPull(db, { projectId, userId, branch, mainHead, current, files, conflicts }) {
  await writeWorkingFiles(db, branch.id, current, files);
  await db.query('UPDATE branches SET base_commit_id = $2 WHERE id = $1', [branch.id, mainHead]);
  await db.query(
    'INSERT INTO team_events (project_id, actor_id, type, commit_id, data) VALUES ($1, $2, $3, $4, $5)',
    [projectId, userId, 'pulled_main', mainHead, { conflicts }]
  );
}

// Starts a pull. Clean merge: writes it and returns { pulled: true }.
// Conflicts: writes nothing and returns { conflicts, mainHead, token } for the
// conflict screen. Main hasn't moved: { upToDate: true }.
async function startPull({ projectId, userId }) {
  return withClient(null, async (db) => {
    const branch = await lockOwnBranch(db, projectId, userId);
    const main = await mainBranch(projectId, db);
    if (!main || !main.head_commit_id || main.head_commit_id === branch.base_commit_id) return { upToDate: true };

    const { ours, files, conflicts } = await computePull(db, branch, main);
    if (!conflicts.length) {
      await finishPull(db, {
        projectId, userId, branch, mainHead: main.head_commit_id, current: ours, files: checkFiles(files), conflicts: 0,
      });
      return { pulled: true };
    }
    // Rule 1: nothing is written. Only the transaction's lock was taken.
    return {
      conflicts: conflicts.map(c => (c.kind === 'lines'
        ? { path: c.path, kind: 'lines', regions: c.regions, chunks: c.chunks }
        : { path: c.path, kind: 'file', reason: c.reason, ours: c.ours, theirs: c.theirs })),
      mainHead: main.head_commit_id,
      token: workingToken(branch.base_commit_id, ours),
    };
  });
}

// Submits the conflict screen's choices: resolutions is { path: content },
// with null meaning "delete it" (file conflicts only). Restarts (code
// 'restart') if main or the working files changed since the pull started.
async function resolvePull({ projectId, userId, mainHead, token, resolutions }) {
  if (!resolutions || typeof resolutions !== 'object' || Array.isArray(resolutions)) throw new TeamError('Send a choice for every conflict.');
  return withClient(null, async (db) => {
    const branch = await lockOwnBranch(db, projectId, userId);
    const main = await mainBranch(projectId, db);
    if (!main || Number(mainHead) !== main.head_commit_id) throw pullError(RESTART_MAIN, 'restart');
    const { ours, files, conflicts } = await computePull(db, branch, main);
    if (token !== workingToken(branch.base_commit_id, ours)) throw pullError(RESTART_FILES, 'restart');

    const final = { ...files };
    const expected = new Set(conflicts.map(c => c.path));
    for (const path of Object.keys(resolutions)) {
      if (!expected.has(path)) throw new TeamError(`${path} didn't have a conflict.`);
    }
    for (const c of conflicts) {
      if (!has(resolutions, c.path)) throw new TeamError(`Choose what to keep in ${c.path} before finishing.`);
      const value = resolutions[c.path];
      if (value === null) {
        if (c.kind !== 'file' || c.reason === 'added-differently') throw new TeamError(`${c.path} can't be deleted here.`);
        continue; // "Delete it": the path stays out of the result.
      }
      if (typeof value !== 'string') throw new TeamError(`The content for ${c.path} must be text.`);
      if (value.length > MAX_FILE_CHARS) throw new TeamError(`${c.path} is too large.`);
      final[c.path] = value;
    }
    await finishPull(db, {
      projectId, userId, branch, mainHead: main.head_commit_id, current: ours, files: checkFiles(final), conflicts: conflicts.length,
    });
    return { pulled: true };
  });
}

module.exports = { RESTART_MAIN, RESTART_FILES, newChanges, workingToken, startPull, resolvePull };
