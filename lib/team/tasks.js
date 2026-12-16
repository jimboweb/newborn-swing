// The task board (briefs/newborn-swing-brief-milestone-7-tasks-undo.md,
// section 2). Uses the existing team_tasks table:
//   status        'todo' (shown as Open), 'claimed' or 'done'
//   owner_user_id who claimed it (or was assigned it)
//   created_by    who added it
//   pr_id         the pull request that finishes it (set from Propose)
//
// Every permission is checked here, inside the transaction that acts on it,
// with the task row locked. The pages only hide buttons for convenience.
//
// Lock order: a task row is always the last lock taken. Propose (branch,
// pull request, task), merging (main, branch, pull request, tasks) and
// removing a member (project, tasks) all follow it, so nothing deadlocks.
const pool = require('../../db');
const { withClient } = require('./store');
const { TeamError } = require('./setup');
const { TeamForbidden } = require('./branch');

const MAX_TASK_TITLE = 100;
const MAX_TASK_NOTES = 1000;
const TASK_STATUSES = ['todo', 'claimed', 'done'];

function taskError(message, code) {
  const err = new TeamError(message);
  err.code = code;
  return err;
}

// The caller on this project: { isTeacher, current } or null when they have
// no access at all (routes answer 404). current: a member not removed.
async function taskAccess(db, projectId, userId) {
  const { rows: [u] } = await db.query('SELECT role FROM users WHERE id = $1', [userId]);
  if (!u) return null;
  const { rows: [p] } = await db.query('SELECT id FROM team_projects WHERE id = $1', [projectId]);
  if (!p) return null;
  if (u.role === 'teacher') return { userId, isTeacher: true, current: true };
  const { rows: [m] } = await db.query(
    'SELECT removed_at FROM team_project_members WHERE project_id = $1 AND user_id = $2', [projectId, userId]);
  if (!m) return null;
  return { userId, isTeacher: false, current: !m.removed_at };
}

// What the caller may do to this task (the brief's table). Used both to
// refuse requests and to decide which buttons the board shows.
function taskPermissions(a, t) {
  if (!a || !a.current) return {};
  const mine = t.owner_user_id === a.userId;
  if (a.isTeacher) {
    return {
      edit: true,
      assign: t.status !== 'done',
      unclaim: t.status === 'claimed',
      done: t.status !== 'done',
      reopen: t.status === 'done',
      delete: true,
    };
  }
  return {
    edit: t.created_by === a.userId && t.status === 'todo',
    claim: t.status === 'todo',
    unclaim: mine && t.status === 'claimed',
    done: mine && t.status === 'claimed',
  };
}

function cleanTitle(raw) {
  const title = String(raw == null ? '' : raw).trim();
  if (!title) throw new TeamError('Give the task a title.');
  if (title.length > MAX_TASK_TITLE) throw new TeamError(`Task titles can be at most ${MAX_TASK_TITLE} characters.`);
  return title;
}

function cleanNotes(raw) {
  const notes = String(raw == null ? '' : raw).trim();
  if (notes.length > MAX_TASK_NOTES) throw new TeamError(`Task notes can be at most ${MAX_TASK_NOTES.toLocaleString('en-US')} characters.`);
  return notes;
}

async function userName(db, id) {
  if (!id) return null;
  const { rows: [u] } = await db.query('SELECT name FROM users WHERE id = $1', [id]);
  return u ? u.name : null;
}

async function taskEvent(db, { projectId, actorId, type, task, data = {} }) {
  await db.query(
    'INSERT INTO team_events (project_id, actor_id, type, pr_id, data) VALUES ($1, $2, $3, $4, $5)',
    [projectId, actorId, type, data.pr_id || null, { task_id: task.id, title: task.title, ...data }]
  );
}

// Runs fn(db, access, task) with the task row locked, after the access
// checks every task action shares.
async function withTask({ projectId, taskId, user }, fn) {
  return withClient(null, async (db) => {
    const a = await taskAccess(db, projectId, user.id);
    if (!a) throw taskError('Team project not found.', 'not_found');
    if (!a.current) throw new TeamForbidden('You were removed from this team, so you can read the tasks but not change them.');
    const { rows: [task] } = await db.query(
      'SELECT * FROM team_tasks WHERE id = $1 AND project_id = $2 FOR UPDATE', [taskId, projectId]);
    if (!task) throw taskError('Task not found.', 'not_found');
    return fn(db, a, task);
  });
}

function refuse(allowed, message) {
  if (!allowed) throw new TeamForbidden(message);
}

// ── Reads ──

// Every task on the project, grouped { todo, claimed, done }, newest first
// within each group, each with what the viewer may do to it.
async function listTasks(projectId, viewer) {
  const { rows } = await pool.query(`
    SELECT t.*, o.name AS owner_name, o.role AS owner_role, c.name AS creator_name, c.role AS creator_role,
           pr.status AS pr_status
    FROM team_tasks t
    LEFT JOIN users o ON o.id = t.owner_user_id
    LEFT JOIN users c ON c.id = t.created_by
    LEFT JOIN pull_requests pr ON pr.id = t.pr_id
    WHERE t.project_id = $1
    ORDER BY t.created_at DESC, t.id DESC`, [projectId]);
  const a = viewer ? await taskAccess(pool, projectId, viewer.id) : null;
  const groups = { todo: [], claimed: [], done: [] };
  for (const t of rows) {
    t.can = taskPermissions(a, t);
    t.mine = !!a && t.owner_user_id === a.userId;
    (groups[t.status] || groups.todo).push(t);
  }
  return groups;
}

// The caller's own claimed tasks, for the Propose dialog's "This finishes
// task:" list. selected: the task already linked to their latest pull
// request, so proposing again after a decline keeps the link.
async function myClaimedTasks(projectId, userId, latestPrId = null) {
  const { rows } = await pool.query(`
    SELECT id, title, pr_id FROM team_tasks
    WHERE project_id = $1 AND owner_user_id = $2 AND status = 'claimed'
    ORDER BY created_at DESC, id DESC`, [projectId, userId]);
  return rows.map(t => ({ id: t.id, title: t.title, selected: !!latestPrId && t.pr_id === latestPrId }));
}

// Current members, for the teacher's Assign list.
async function assignableMembers(projectId) {
  const { rows } = await pool.query(`
    SELECT u.id, u.name FROM team_project_members m JOIN users u ON u.id = m.user_id
    WHERE m.project_id = $1 AND m.removed_at IS NULL ORDER BY u.name`, [projectId]);
  return rows;
}

// ── Actions ──

async function addTask({ projectId, user, title, notes }) {
  title = cleanTitle(title);
  notes = cleanNotes(notes);
  return withClient(null, async (db) => {
    const a = await taskAccess(db, projectId, user.id);
    if (!a) throw taskError('Team project not found.', 'not_found');
    if (!a.current) throw new TeamForbidden('You were removed from this team, so you can read the tasks but not change them.');
    const { rows: [task] } = await db.query(
      `INSERT INTO team_tasks (project_id, title, notes, status, created_by) VALUES ($1, $2, $3, 'todo', $4) RETURNING *`,
      [projectId, title, notes, user.id]);
    await taskEvent(db, { projectId, actorId: user.id, type: 'task_added', task });
    return task;
  });
}

async function editTask({ projectId, taskId, user, title, notes }) {
  title = cleanTitle(title);
  notes = cleanNotes(notes);
  return withTask({ projectId, taskId, user }, async (db, a, task) => {
    refuse(taskPermissions(a, task).edit,
      a.isTeacher ? "You can't edit this task." : 'You can only edit tasks you added, while they are still open.');
    const { rows: [updated] } = await db.query(
      'UPDATE team_tasks SET title = $2, notes = $3, updated_at = NOW() WHERE id = $1 RETURNING *', [task.id, title, notes]);
    return updated;
  });
}

async function claimTask({ projectId, taskId, user }) {
  return withTask({ projectId, taskId, user }, async (db, a, task) => {
    if (a.isTeacher) throw new TeamForbidden('Assign the task to a member instead.');
    if (task.status === 'claimed') {
      throw taskError(task.owner_user_id === a.userId ? 'You already claimed this task.' : 'Someone else claimed this task first.', 'conflict');
    }
    refuse(taskPermissions(a, task).claim, 'Only an open task can be claimed.');
    const { rows: [updated] } = await db.query(
      `UPDATE team_tasks SET status = 'claimed', owner_user_id = $2, pr_id = NULL, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [task.id, a.userId]);
    await taskEvent(db, { projectId, actorId: a.userId, type: 'task_claimed', task });
    return updated;
  });
}

// Teacher only: give an open or claimed task to a current member.
async function assignTask({ projectId, taskId, user, assigneeId }) {
  return withTask({ projectId, taskId, user }, async (db, a, task) => {
    refuse(a.isTeacher, 'Only the teacher can assign tasks.');
    refuse(taskPermissions(a, task).assign, 'Reopen this task before assigning it.');
    const { rows: [m] } = await db.query(`
      SELECT u.id, u.name FROM team_project_members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = $1 AND m.user_id = $2 AND m.removed_at IS NULL`, [projectId, Number(assigneeId)]);
    if (!m) throw new TeamError('Choose a member of this team.');
    if (task.status === 'claimed' && task.owner_user_id === m.id) return task;
    // A new owner starts without the old owner's pull request link.
    const { rows: [updated] } = await db.query(
      `UPDATE team_tasks SET status = 'claimed', owner_user_id = $2,
         pr_id = CASE WHEN owner_user_id = $2 THEN pr_id END, updated_at = NOW()
       WHERE id = $1 RETURNING *`, [task.id, m.id]);
    await taskEvent(db, { projectId, actorId: a.userId, type: 'task_assigned', task, data: { user_id: m.id, name: m.name } });
    return updated;
  });
}

async function unclaimTask({ projectId, taskId, user }) {
  return withTask({ projectId, taskId, user }, async (db, a, task) => {
    refuse(taskPermissions(a, task).unclaim,
      task.status !== 'claimed' ? 'This task isn\'t claimed.' : 'You can only unclaim your own tasks.');
    const { rows: [updated] } = await db.query(
      `UPDATE team_tasks SET status = 'todo', owner_user_id = NULL, pr_id = NULL, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [task.id]);
    await taskEvent(db, {
      projectId, actorId: a.userId, type: 'task_unclaimed', task,
      data: { user_id: task.owner_user_id, name: await userName(db, task.owner_user_id) },
    });
    return updated;
  });
}

async function finishTask({ projectId, taskId, user }) {
  return withTask({ projectId, taskId, user }, async (db, a, task) => {
    refuse(taskPermissions(a, task).done,
      task.status === 'done' ? 'This task is already done.' : 'You can only mark your own claimed tasks done.');
    const { rows: [updated] } = await db.query(
      `UPDATE team_tasks SET status = 'done', updated_at = NOW() WHERE id = $1 RETURNING *`, [task.id]);
    await taskEvent(db, {
      projectId, actorId: a.userId, type: 'task_done', task,
      data: { user_id: task.owner_user_id, name: await userName(db, task.owner_user_id) },
    });
    return updated;
  });
}

// Teacher only: a done task goes back to Open, unclaimed and unlinked.
async function reopenTask({ projectId, taskId, user }) {
  return withTask({ projectId, taskId, user }, async (db, a, task) => {
    refuse(a.isTeacher, 'Only the teacher can reopen a task.');
    refuse(taskPermissions(a, task).reopen, 'Only a done task can be reopened.');
    const { rows: [updated] } = await db.query(
      `UPDATE team_tasks SET status = 'todo', owner_user_id = NULL, pr_id = NULL, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [task.id]);
    await taskEvent(db, { projectId, actorId: a.userId, type: 'task_reopened', task });
    return updated;
  });
}

async function deleteTask({ projectId, taskId, user }) {
  return withTask({ projectId, taskId, user }, async (db, a, task) => {
    refuse(a.isTeacher, 'Only the teacher can delete tasks.');
    await db.query('DELETE FROM team_tasks WHERE id = $1', [task.id]);
    await taskEvent(db, { projectId, actorId: a.userId, type: 'task_deleted', task });
    return { deleted: true };
  });
}

// ── Hooks used inside other transactions ──

// Merging a pull request finishes every claimed task linked to it. Called
// from approveAndMerge after the merge is written, in its transaction.
async function finishTasksForPr(db, { projectId, pr, actorId }) {
  const { rows } = await db.query(
    `UPDATE team_tasks SET status = 'done', updated_at = NOW()
     WHERE project_id = $1 AND pr_id = $2 AND status = 'claimed' RETURNING *`, [projectId, pr.id]);
  for (const task of rows) {
    await taskEvent(db, {
      projectId, actorId, type: 'task_done', task,
      data: { auto: true, pr_id: pr.id, user_id: task.owner_user_id, name: await userName(db, task.owner_user_id) },
    });
  }
  return rows.length;
}

module.exports = {
  MAX_TASK_TITLE, MAX_TASK_NOTES, TASK_STATUSES,
  taskPermissions, listTasks, myClaimedTasks, assignableMembers,
  addTask, editTask, claimTask, assignTask, unclaimTask, finishTask, reopenTask, deleteTask,
  finishTasksForPr,
};
