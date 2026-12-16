// Teacher setup for team projects: create a project, and add, remove, re-add
// members and change their roles. Every change is one transaction and
// records a team_events row. Only the team tables (and blobs, through
// store.js) are written; users and listing_directories are only read.
const pool = require('../../db');
const { withClient, createCommit, readCommitFiles } = require('./store');
const { normalizeFileMap } = require('./files');

const ROLES = ['contributor', 'reviewer'];
const DEFAULT_STARTER = { 'index.html': '', 'style.css': '', 'script.js': '' };
const MAX_TITLE = 100;

class TeamError extends Error {}

async function event(db, { projectId, actorId, type, commitId = null, data = {} }) {
  await db.query(
    'INSERT INTO team_events (project_id, actor_id, type, commit_id, data) VALUES ($1, $2, $3, $4, $5)',
    [projectId, actorId, type, commitId, data]
  );
}

// "Alex Smith" -> "alex-s"; "Ana María de la Cruz" -> "ana-c"; "Cher" -> "cher".
function baseBranchName(fullName) {
  const words = String(fullName || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().split(/\s+/)
    .map(w => w.replace(/[^a-z0-9]/g, '')).filter(Boolean);
  if (!words.length) return 'student';
  const first = words[0].slice(0, 20);
  return words.length > 1 ? `${first}-${words[words.length - 1][0]}` : first;
}

// Adds -2, -3, ... when the name is taken in this project (or is "main").
function uniqueBranchName(base, taken) {
  const used = new Set(taken);
  used.add('main');
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

function cleanRoles(roles) {
  const list = [...new Set((Array.isArray(roles) ? roles : [roles]).filter(r => ROLES.includes(r)))];
  if (!list.length) throw new TeamError('A member needs at least one role: contributor, reviewer, or both.');
  return ROLES.filter(r => list.includes(r)); // stable order
}

// Creates the project, its main branch and the initial commit of the starter
// files; points main's head, pushed and base commits and main_branch_id at it.
async function createProject({ title, kind = 'html', listingDirectoryId = null, starterFiles = DEFAULT_STARTER, teacherId }) {
  title = String(title || '').trim();
  if (!title) throw new TeamError('Give the project a title.');
  if (title.length > MAX_TITLE) throw new TeamError(`Titles can be at most ${MAX_TITLE} characters.`);
  if (kind !== 'html') throw new TeamError('Only HTML team projects are available for now.');
  let files;
  try { files = normalizeFileMap(starterFiles); } catch (e) { throw new TeamError(e.message); }
  if (!Object.keys(files).length) throw new TeamError('A project needs at least one starter file.');

  return withClient(null, async (db) => {
    let directoryId = null;
    if (listingDirectoryId) {
      const { rows } = await db.query('SELECT id FROM listing_directories WHERE id = $1 AND NOT is_practice', [listingDirectoryId]);
      if (!rows.length) throw new TeamError('That listing directory doesn\'t exist.');
      directoryId = rows[0].id;
    }
    const { rows: [project] } = await db.query(
      'INSERT INTO team_projects (title, kind, listing_directory_id, created_by) VALUES ($1, $2, $3, $4) RETURNING *',
      [title, kind, directoryId, teacherId]
    );
    const { rows: [main] } = await db.query(
      'INSERT INTO branches (project_id, name, owner_user_id) VALUES ($1, \'main\', NULL) RETURNING *',
      [project.id]
    );
    const commit = await createCommit({
      projectId: project.id, branchId: main.id, files,
      message: 'Starter files', authorIds: [teacherId], parentIds: [],
    }, db);
    await db.query(
      'UPDATE branches SET head_commit_id = $1, pushed_commit_id = $1, base_commit_id = $1 WHERE id = $2',
      [commit.id, main.id]
    );
    await db.query('UPDATE team_projects SET main_branch_id = $1 WHERE id = $2', [main.id, project.id]);
    await event(db, { projectId: project.id, actorId: teacherId, type: 'project_created', commitId: commit.id, data: { title, files: Object.keys(files).sort() } });
    return { ...project, main_branch_id: main.id };
  });
}

// Locks the project row so concurrent member changes queue up.
async function lockProject(db, projectId) {
  const { rows } = await db.query('SELECT * FROM team_projects WHERE id = $1 FOR UPDATE', [projectId]);
  if (!rows.length) throw new TeamError('That team project doesn\'t exist.');
  return rows[0];
}

// Adds a student, or re-adds a removed one (their branch and work intact).
// A new member gets a branch named after them, at main's current head, with
// main's files copied into working_files, and the contributor role.
async function addMember({ projectId, userId, actorId }) {
  return withClient(null, async (db) => {
    const project = await lockProject(db, projectId);
    const { rows: [student] } = await db.query('SELECT id, name, role FROM users WHERE id = $1', [userId]);
    if (!student || student.role !== 'student') throw new TeamError('Only students can be added to a team project.');

    const { rows: [existing] } = await db.query(
      'SELECT * FROM team_project_members WHERE project_id = $1 AND user_id = $2', [projectId, userId]
    );
    if (existing && !existing.removed_at) throw new TeamError(`${student.name} is already on this team.`);
    if (existing) {
      await db.query('UPDATE team_project_members SET removed_at = NULL WHERE project_id = $1 AND user_id = $2', [projectId, userId]);
      const { rows: [branch] } = await db.query(
        'UPDATE branches SET read_only = false WHERE project_id = $1 AND owner_user_id = $2 RETURNING name', [projectId, userId]
      );
      await event(db, { projectId, actorId, type: 'member_readded', data: { user_id: userId, name: student.name, branch: branch && branch.name } });
      return { readded: true, branch };
    }

    const { rows: [main] } = await db.query('SELECT * FROM branches WHERE id = $1', [project.main_branch_id]);
    const { rows: names } = await db.query('SELECT name FROM branches WHERE project_id = $1', [projectId]);
    const name = uniqueBranchName(baseBranchName(student.name), names.map(r => r.name));
    const { rows: [branch] } = await db.query(
      `INSERT INTO branches (project_id, name, owner_user_id, head_commit_id, pushed_commit_id, base_commit_id)
       VALUES ($1, $2, $3, $4, $4, $4) RETURNING *`,
      [projectId, name, userId, main.head_commit_id]
    );
    const files = await readCommitFiles(main.head_commit_id, db);
    for (const [path, content] of Object.entries(files)) {
      await db.query('INSERT INTO working_files (branch_id, path, content) VALUES ($1, $2, $3)', [branch.id, path, content]);
    }
    await db.query(
      'INSERT INTO team_project_members (project_id, user_id, roles) VALUES ($1, $2, $3)',
      [projectId, userId, ['contributor']]
    );
    await event(db, { projectId, actorId, type: 'member_added', commitId: main.head_commit_id, data: { user_id: userId, name: student.name, branch: name, roles: ['contributor'] } });
    return { readded: false, branch };
  });
}

async function activeMember(db, projectId, userId) {
  const { rows: [m] } = await db.query(
    `SELECT m.*, u.name FROM team_project_members m JOIN users u ON u.id = m.user_id
     WHERE m.project_id = $1 AND m.user_id = $2`, [projectId, userId]
  );
  if (!m || m.removed_at) throw new TeamError('That student isn\'t on this team.');
  return m;
}

async function setRoles({ projectId, userId, roles, actorId }) {
  const next = cleanRoles(roles);
  return withClient(null, async (db) => {
    await lockProject(db, projectId);
    const m = await activeMember(db, projectId, userId);
    if (m.roles.join(',') === next.join(',')) return { changed: false };
    await db.query('UPDATE team_project_members SET roles = $3 WHERE project_id = $1 AND user_id = $2', [projectId, userId, next]);
    await event(db, { projectId, actorId, type: 'roles_changed', data: { user_id: userId, name: m.name, from: m.roles, to: next } });
    return { changed: true };
  });
}

// Marks the member removed and makes their branch read-only. Their branch,
// commits and any merged work stay.
async function removeMember({ projectId, userId, actorId }) {
  return withClient(null, async (db) => {
    await lockProject(db, projectId);
    const m = await activeMember(db, projectId, userId);
    await db.query('UPDATE team_project_members SET removed_at = NOW() WHERE project_id = $1 AND user_id = $2', [projectId, userId]);
    const { rows: [branch] } = await db.query(
      'UPDATE branches SET read_only = true WHERE project_id = $1 AND owner_user_id = $2 RETURNING name', [projectId, userId]
    );
    await event(db, { projectId, actorId, type: 'member_removed', data: { user_id: userId, name: m.name, branch: branch && branch.name } });
    // Milestone 7: their claimed tasks go back to Open, each with a timeline line.
    const { rows: released } = await db.query(
      `UPDATE team_tasks SET status = 'todo', owner_user_id = NULL, pr_id = NULL, updated_at = NOW()
       WHERE project_id = $1 AND owner_user_id = $2 AND status = 'claimed' RETURNING id, title`, [projectId, userId]);
    for (const t of released) {
      await event(db, { projectId, actorId, type: 'task_released', data: { task_id: t.id, title: t.title, user_id: userId, name: m.name } });
    }
  });
}

// ── Reads for the teacher pages ──

async function listProjects() {
  const { rows } = await pool.query(`
    SELECT p.*, d.name AS directory_name,
           (SELECT COUNT(*)::int FROM team_project_members m WHERE m.project_id = p.id AND m.removed_at IS NULL) AS member_count
    FROM team_projects p LEFT JOIN listing_directories d ON d.id = p.listing_directory_id
    ORDER BY p.created_at DESC`);
  return rows;
}

async function getProject(projectId) {
  const { rows: [project] } = await pool.query(`
    SELECT p.*, d.name AS directory_name, d.public_slug AS directory_slug
    FROM team_projects p LEFT JOIN listing_directories d ON d.id = p.listing_directory_id
    WHERE p.id = $1`, [projectId]);
  if (!project) return null;
  const [{ rows: members }, { rows: branches }, { rows: events }] = await Promise.all([
    pool.query(`
      SELECT m.*, u.name, u.email, b.id AS branch_id, b.name AS branch_name, b.read_only
      FROM team_project_members m JOIN users u ON u.id = m.user_id
      LEFT JOIN branches b ON b.project_id = m.project_id AND b.owner_user_id = m.user_id
      WHERE m.project_id = $1
      ORDER BY (m.removed_at IS NOT NULL), u.name`, [projectId]),
    pool.query(`
      SELECT b.*, u.name AS owner_name FROM branches b LEFT JOIN users u ON u.id = b.owner_user_id
      WHERE b.project_id = $1 ORDER BY (b.owner_user_id IS NOT NULL), b.name`, [projectId]),
    pool.query(`
      SELECT e.*, u.name AS actor_name FROM team_events e LEFT JOIN users u ON u.id = e.actor_id
      WHERE e.project_id = $1 ORDER BY e.created_at DESC, e.id DESC LIMIT 200`, [projectId]),
  ]);
  const main = branches.find(b => b.id === project.main_branch_id);
  const mainFiles = main && main.head_commit_id ? await readCommitFiles(main.head_commit_id) : {};
  return { project, members, branches, events, mainFiles };
}

async function getBranch(projectId, branchId) {
  const { rows: [branch] } = await pool.query(`
    SELECT b.*, u.name AS owner_name FROM branches b LEFT JOIN users u ON u.id = b.owner_user_id
    WHERE b.id = $1 AND b.project_id = $2`, [branchId, projectId]);
  if (!branch) return null;
  let files;
  if (branch.owner_user_id === null) {
    // Main has no working files: show its head commit.
    files = branch.head_commit_id ? await readCommitFiles(branch.head_commit_id) : {};
  } else {
    const { rows } = await pool.query('SELECT path, content FROM working_files WHERE branch_id = $1 ORDER BY path', [branchId]);
    files = Object.fromEntries(rows.map(r => [r.path, r.content]));
  }
  return { branch, files };
}

// Students for the add-member list, with whether each is on this team.
async function studentsForProject(projectId) {
  const { rows } = await pool.query(`
    SELECT u.id, u.name, u.email, m.removed_at, (m.user_id IS NOT NULL) AS was_member
    FROM users u LEFT JOIN team_project_members m ON m.user_id = u.id AND m.project_id = $1
    WHERE u.role = 'student' ORDER BY u.name`, [projectId]);
  return rows;
}

async function listDirectories() {
  const { rows } = await pool.query('SELECT id, name FROM listing_directories WHERE NOT is_practice ORDER BY name');
  return rows;
}

module.exports = {
  ROLES, DEFAULT_STARTER, TeamError,
  baseBranchName, uniqueBranchName, cleanRoles,
  createProject, addMember, setRoles, removeMember,
  listProjects, getProject, getBranch, studentsForProject, listDirectories,
};
