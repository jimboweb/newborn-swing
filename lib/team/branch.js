// Student branches and Propose change
// (briefs/newborn-swing-brief-milestone-4-student-branch.md).
//
// Every function here acts on the CALLER's own branch, found from
// (projectId, userId): no function takes a branch id from a student, so a
// student can't reach another student's branch by changing a request.
//
// Nothing here merges anything, moves main's head, or writes a merge result
// (brief section 4). Main's files are only ever read.
const pool = require('../../db');
const { withClient, createCommit, readCommitFiles } = require('./store');
const { diffFiles } = require('./diff');
const { MAX_FILES, MAX_FILE_CHARS, normalizeContent, pathError, has } = require('./files');
const { TeamError } = require('./setup');

// Refused because of who is asking (403), not because of what they sent.
class TeamForbidden extends TeamError {}

// A TeamError the routes answer with 404 ('not_found') or 409 ('conflict').
function teamError(message, code) {
  const err = new TeamError(message);
  err.code = code;
  return err;
}

const ACTIVE_PR = ['open', 'changes_requested'];
const MIN_MESSAGE = 10;
const MAX_MESSAGE = 2000;

// ── Membership ──

// The caller's place on a team project, or null if they were never a member
// (routes answer 404). A removed member still gets their context: they can
// open their branch read-only (brief section 5).
async function membership(projectId, userId) {
  if (!Number.isInteger(projectId) || !Number.isInteger(userId)) return null;
  const { rows: [row] } = await pool.query(`
    SELECT p.id AS project_id, p.title, p.kind, p.main_branch_id,
           m.roles, m.removed_at, b.id AS branch_id
    FROM team_project_members m
    JOIN team_projects p ON p.id = m.project_id
    LEFT JOIN branches b ON b.project_id = m.project_id AND b.owner_user_id = m.user_id
    WHERE m.project_id = $1 AND m.user_id = $2`, [projectId, userId]);
  if (!row) return null;
  const { rows: [branch] } = row.branch_id
    ? await pool.query('SELECT * FROM branches WHERE id = $1', [row.branch_id])
    : { rows: [null] };
  const ctx = {
    userId,
    project: { id: row.project_id, title: row.title, kind: row.kind, main_branch_id: row.main_branch_id },
    roles: row.roles,
    removed: !!row.removed_at,
    branch,
  };
  ctx.readOnlyReason = readOnlyReason(ctx);
  return ctx;
}

// Why the caller can't edit their branch, or null if they can.
//   'removed'  removed from the team (their branch is read-only, work kept)
//   'reviewer' a reviewer but not a contributor on this team
//   'missing'  no branch (shouldn't happen: every member gets one)
function readOnlyReason(ctx) {
  if (ctx.removed || (ctx.branch && ctx.branch.read_only)) return 'removed';
  if (!ctx.branch) return 'missing';
  if (!ctx.roles.includes('contributor')) return 'reviewer';
  return null;
}

const READ_ONLY_TEXT = {
  removed: 'You were removed from this team, so your branch is read-only. Your work is kept.',
  reviewer: "You're a reviewer on this team, not a contributor, so your branch is read-only.",
  missing: "You don't have a branch on this team.",
};

function requireEditable(ctx) {
  if (ctx.readOnlyReason) throw new TeamForbidden(READ_ONLY_TEXT[ctx.readOnlyReason]);
}

// Team projects the student is a current member of, for the dashboard link
// and the /team list.
async function listStudentProjects(userId) {
  const { rows } = await pool.query(`
    SELECT p.id, p.title FROM team_project_members m JOIN team_projects p ON p.id = m.project_id
    WHERE m.user_id = $1 AND m.removed_at IS NULL AND p.archived_at IS NULL
    ORDER BY p.title, p.id`, [userId]);
  return rows;
}

// ── Working files ──

async function readWorkingFiles(branchId, db = pool) {
  const { rows } = await db.query('SELECT path, content FROM working_files WHERE branch_id = $1 ORDER BY path', [branchId]);
  return Object.fromEntries(rows.map(r => [r.path, r.content]));
}

function checkContent(path, content) {
  if (typeof content !== 'string') throw new TeamError('File content must be text.');
  const normalized = normalizeContent(content);
  if (normalized.length > MAX_FILE_CHARS) throw new TeamError(`${path} is too large: files can be at most ${MAX_FILE_CHARS.toLocaleString('en-US')} characters.`);
  return normalized;
}

function checkPath(path) {
  const err = pathError(path);
  if (err) throw new TeamError(err);
  return path;
}

async function saveWorkingFile(ctx, path, content) {
  requireEditable(ctx);
  const normalized = checkContent(path, content);
  const { rowCount } = await pool.query(
    'UPDATE working_files SET content = $3, updated_at = NOW() WHERE branch_id = $1 AND path = $2',
    [ctx.branch.id, path, normalized]
  );
  if (!rowCount) throw teamError(`There is no file called ${path}.`, 'not_found');
}

async function createWorkingFile(ctx, path) {
  requireEditable(ctx);
  path = checkPath(typeof path === 'string' ? path.trim() : path);
  return withClient(null, async (db) => {
    // Lock the branch so two creates can't both slip under the file limit.
    await db.query('SELECT id FROM branches WHERE id = $1 FOR UPDATE', [ctx.branch.id]);
    const { rows: [{ n }] } = await db.query('SELECT COUNT(*)::int AS n FROM working_files WHERE branch_id = $1', [ctx.branch.id]);
    if (n >= MAX_FILES) throw new TeamError(`A project can have at most ${MAX_FILES} files.`);
    const { rowCount } = await db.query(
      'INSERT INTO working_files (branch_id, path, content) VALUES ($1, $2, \'\') ON CONFLICT DO NOTHING',
      [ctx.branch.id, path]
    );
    if (!rowCount) throw teamError('A file with that name already exists.', 'conflict');
    return { path, content: '' };
  });
}

async function renameWorkingFile(ctx, from, to) {
  requireEditable(ctx);
  to = checkPath(typeof to === 'string' ? to.trim() : to);
  if (to === from) return { path: to };
  return withClient(null, async (db) => {
    const { rows: [taken] } = await db.query('SELECT 1 FROM working_files WHERE branch_id = $1 AND path = $2', [ctx.branch.id, to]);
    if (taken) throw teamError('A file with that name already exists.', 'conflict');
    const { rowCount } = await db.query(
      'UPDATE working_files SET path = $3, updated_at = NOW() WHERE branch_id = $1 AND path = $2',
      [ctx.branch.id, from, to]
    );
    if (!rowCount) throw teamError(`There is no file called ${from}.`, 'not_found');
    return { path: to };
  });
}

async function deleteWorkingFile(ctx, path) {
  requireEditable(ctx);
  const { rowCount } = await pool.query('DELETE FROM working_files WHERE branch_id = $1 AND path = $2', [ctx.branch.id, path]);
  if (!rowCount) throw teamError(`There is no file called ${path}.`, 'not_found');
}

// ── Changes and Propose ──

// What changed on the branch since its head commit: diffFiles statuses, with
// both versions of each changed file for the Propose dialog's diff editor.
function changedFiles(headFiles, workingFiles) {
  return diffFiles(headFiles, workingFiles)
    .filter(d => d.status !== 'unchanged')
    .map(d => ({
      path: d.path,
      status: d.status,
      before: has(headFiles, d.path) ? normalizeContent(headFiles[d.path]) : '',
      after: has(workingFiles, d.path) ? normalizeContent(workingFiles[d.path]) : '',
    }));
}

async function branchChanges(ctx) {
  if (!ctx.branch) return { headFiles: {}, workingFiles: {}, changes: [] };
  const [headFiles, workingFiles] = await Promise.all([
    ctx.branch.head_commit_id ? readCommitFiles(ctx.branch.head_commit_id) : {},
    readWorkingFiles(ctx.branch.id),
  ]);
  return { headFiles, workingFiles, changes: changedFiles(headFiles, workingFiles) };
}

// Where a test gate runs before a proposal is accepted. HTML projects have no
// tests, so it always passes; Python team projects will add one here.
// Returns { passed, results } — results is stored in check_results.
async function runProposalGate(/* { project, files } */) {
  return { passed: true, results: null };
}

// Commit the student's working files and open (or update) their pull request,
// in one transaction (brief section 2, "Propose change").
async function propose({ projectId, userId, message }) {
  message = String(message == null ? '' : message).trim();
  if (message.length < MIN_MESSAGE) throw new TeamError(`Say what you changed and why, in at least ${MIN_MESSAGE} characters.`);
  if (message.length > MAX_MESSAGE) throw new TeamError(`Keep the message under ${MAX_MESSAGE} characters.`);

  return withClient(null, async (db) => {
    // The branch row lock serializes proposals on one branch, so two at once
    // can't both open a pull request (one-active-PR rule, enforced here).
    const { rows: [branch] } = await db.query(
      'SELECT * FROM branches WHERE project_id = $1 AND owner_user_id = $2 FOR UPDATE', [projectId, userId]
    );
    const { rows: [member] } = await db.query(
      'SELECT roles, removed_at FROM team_project_members WHERE project_id = $1 AND user_id = $2', [projectId, userId]
    );
    const { rows: [project] } = await db.query('SELECT id, kind FROM team_projects WHERE id = $1', [projectId]);
    if (!member || !project) throw new TeamForbidden("You're not on this team.");
    const ctx = { roles: member.roles, removed: !!member.removed_at, branch };
    const reason = readOnlyReason(ctx);
    if (reason) throw new TeamForbidden(READ_ONLY_TEXT[reason]);

    const headFiles = branch.head_commit_id ? await readCommitFiles(branch.head_commit_id, db) : {};
    const workingFiles = await readWorkingFiles(branch.id, db);
    const changes = changedFiles(headFiles, workingFiles);
    if (!changes.length) throw new TeamError('There are no changes to propose: your branch matches your last proposal.');

    const gate = await runProposalGate({ project, files: workingFiles });
    if (!gate.passed) throw new TeamError('Your change didn\'t pass the checks.');

    const commit = await createCommit({
      projectId, branchId: branch.id, files: workingFiles, message,
      authorIds: [userId], parentIds: branch.head_commit_id ? [branch.head_commit_id] : [],
    }, db);
    // Stage 1: head and pushed always move together.
    await db.query('UPDATE branches SET head_commit_id = $2, pushed_commit_id = $2 WHERE id = $1', [branch.id, commit.id]);

    const { rows: [existing] } = await db.query(
      'SELECT * FROM pull_requests WHERE branch_id = $1 AND status = ANY($2) ORDER BY id FOR UPDATE', [branch.id, ACTIVE_PR]
    );
    let pr;
    if (existing) {
      ({ rows: [pr] } = await db.query(
        `UPDATE pull_requests SET head_commit_id = $2, status = 'open', check_results = $3, updated_at = NOW()
         WHERE id = $1 RETURNING *`, [existing.id, commit.id, gate.results]
      ));
    } else {
      ({ rows: [pr] } = await db.query(
        `INSERT INTO pull_requests (project_id, branch_id, author_id, base_commit_id, head_commit_id, status, message, check_results)
         VALUES ($1, $2, $3, $4, $5, 'open', $6, $7) RETURNING *`,
        [projectId, branch.id, userId, branch.base_commit_id, commit.id, message, gate.results]
      ));
    }
    await db.query(
      `INSERT INTO team_events (project_id, actor_id, type, pr_id, commit_id, data) VALUES ($1, $2, $3, $4, $5, $6)`,
      [projectId, userId, existing ? 'change_updated' : 'change_proposed', pr.id, commit.id,
        { message, files: changes.map(c => ({ path: c.path, status: c.status })) }]
    );
    return { commit, pr, headFiles: workingFiles };
  });
}

// ── Pull requests ──

// The student's latest pull request on this branch (any status), or null.
async function latestPullRequest(branchId) {
  if (!branchId) return null;
  const { rows: [pr] } = await pool.query(
    'SELECT * FROM pull_requests WHERE branch_id = $1 ORDER BY (status = ANY($2)) DESC, updated_at DESC, id DESC LIMIT 1',
    [branchId, ACTIVE_PR]
  );
  return pr || null;
}

// Commits added to a pull request since it opened: the commits on its branch
// from the moment it was created up to its head.
async function pullRequestCommits(pr, db = pool) {
  const { rows } = await db.query(
    `SELECT c.id, c.message, c.created_at, c.author_ids FROM commits c
     WHERE c.branch_id = $1 AND c.created_at >= $2 AND c.id <= $3 ORDER BY c.id`,
    [pr.branch_id, pr.created_at, pr.head_commit_id]
  );
  return rows;
}

async function pullRequestFiles(pr) {
  const [base, head] = await Promise.all([
    pr.base_commit_id ? readCommitFiles(pr.base_commit_id) : {},
    pr.head_commit_id ? readCommitFiles(pr.head_commit_id) : {},
  ]);
  return changedFiles(base, head);
}

// Every pull request on a project, newest activity first, with its commits
// and changed files (status only), for the teacher's project page.
async function listPullRequests(projectId) {
  const { rows } = await pool.query(`
    SELECT pr.*, u.name AS author_name, b.name AS branch_name
    FROM pull_requests pr LEFT JOIN users u ON u.id = pr.author_id JOIN branches b ON b.id = pr.branch_id
    WHERE pr.project_id = $1 ORDER BY pr.updated_at DESC, pr.id DESC`, [projectId]);
  for (const pr of rows) {
    pr.commits = await pullRequestCommits(pr);
    pr.files = (await pullRequestFiles(pr)).map(({ path, status }) => ({ path, status }));
  }
  return rows;
}

// One pull request with full before/after contents for the diff view.
async function getPullRequest(projectId, prId) {
  const { rows: [pr] } = await pool.query(`
    SELECT pr.*, u.name AS author_name, b.name AS branch_name
    FROM pull_requests pr LEFT JOIN users u ON u.id = pr.author_id JOIN branches b ON b.id = pr.branch_id
    WHERE pr.project_id = $1 AND pr.id = $2`, [projectId, prId]);
  if (!pr) return null;
  pr.commits = await pullRequestCommits(pr);
  pr.files = await pullRequestFiles(pr);
  return pr;
}

// ── Team home ──

async function teamHome(ctx) {
  const projectId = ctx.project.id;
  const [{ rows: members }, { rows: events }, { rows: [main] }] = await Promise.all([
    pool.query(`
      SELECT u.id, u.name, m.roles FROM team_project_members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = $1 AND m.removed_at IS NULL ORDER BY u.name`, [projectId]),
    pool.query(`
      SELECT e.type, e.data, e.created_at, e.actor_id, u.name AS actor_name, u.role AS actor_role
      FROM team_events e LEFT JOIN users u ON u.id = e.actor_id
      WHERE e.project_id = $1 ORDER BY e.created_at DESC, e.id DESC LIMIT 100`, [projectId]),
    pool.query('SELECT head_commit_id FROM branches WHERE id = $1', [ctx.project.main_branch_id]),
  ]);
  const mainFiles = main && main.head_commit_id ? await readCommitFiles(main.head_commit_id) : {};
  const pr = await latestPullRequest(ctx.branch && ctx.branch.id);
  return {
    members,
    mainFiles,
    pr,
    timeline: events.map(e => ({ at: e.created_at, text: describeEvent(e) })),
  };
}

const PR_STATUS_TEXT = { open: 'Open', changes_requested: 'Changes requested', merged: 'Merged', declined: 'Declined' };

// One timeline entry in plain words ("Maya proposed a change"). Plain text:
// the views escape it.
function describeEvent(e) {
  const d = e.data || {};
  const who = e.actor_role === 'teacher' ? 'Teacher' : (e.actor_name || 'Someone');
  const roleWords = r => (r || []).map(x => (x === 'contributor' ? 'a contributor' : x === 'reviewer' ? 'a reviewer' : x)).join(' and ');
  switch (e.type) {
    case 'project_created': return `${who} created the project`;
    case 'member_added': return `${who} added ${d.name || 'a student'} to the team`;
    case 'member_readded': return `${who} added ${d.name || 'a student'} back to the team`;
    case 'member_removed': return `${who} removed ${d.name || 'a student'} from the team`;
    case 'roles_changed': return `${who} made ${d.name || 'a student'} ${roleWords(d.to)}`;
    case 'change_proposed': return `${who} proposed a change`;
    case 'change_updated': return `${who} updated their proposed change`;
    default: return `${who}: ${String(e.type).replace(/_/g, ' ')}`;
  }
}

module.exports = {
  TeamForbidden, ACTIVE_PR, MIN_MESSAGE, MAX_MESSAGE, READ_ONLY_TEXT, PR_STATUS_TEXT,
  membership, readOnlyReason, listStudentProjects,
  readWorkingFiles, saveWorkingFile, createWorkingFile, renameWorkingFile, deleteWorkingFile,
  changedFiles, branchChanges, runProposalGate, propose,
  latestPullRequest, pullRequestCommits, listPullRequests, getPullRequest,
  teamHome, describeEvent,
};
