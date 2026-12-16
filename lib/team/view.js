// Viewing teammates' branches, read-only
// (briefs/newborn-swing-brief-milestone-7-tasks-undo.md, section 4).
//
// The teacher's setting team_projects.settings.teammate_view (default off)
// lets every current member view every other member's branch. Reviewers and
// the teacher can always view any branch. Nothing here writes to a branch:
// the page only reads working files.
const pool = require('../../db');
const { TeamError } = require('./setup');

async function projectSettings(projectId, db = pool) {
  const { rows: [p] } = await db.query('SELECT settings FROM team_projects WHERE id = $1', [projectId]);
  return (p && p.settings) || {};
}

const teammateViewOn = settings => settings.teammate_view === true;

// Whether this caller (reviewAccess's result) may open other members'
// branches on a project with these settings.
function canViewTeammates(access, settings) {
  if (!access) return false;
  if (access.isTeacher) return true;
  if (access.removed) return false;
  return access.roles.includes('reviewer') || teammateViewOn(settings);
}

// Turns the setting on or off, with a timeline line. Only settings.
// teammate_view changes; every other key in settings is kept.
async function setTeammateView({ projectId, on, actorId }) {
  const value = on === true;
  const { rows: [p] } = await pool.query(
    `UPDATE team_projects SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object('teammate_view', $2::boolean)
     WHERE id = $1 RETURNING id`, [projectId, value]);
  if (!p) throw new TeamError('That team project doesn\'t exist.');
  await pool.query(
    'INSERT INTO team_events (project_id, actor_id, type, data) VALUES ($1, $2, $3, $4)',
    [projectId, actorId, 'teammate_view_changed', { on: value }]);
  return value;
}

// Another member's branch and working files, or null (routes answer 404).
// The target must be a member with a branch; the teacher may also open a
// removed member's branch.
async function teammateBranch({ access, settings, projectId, targetUserId }) {
  if (!canViewTeammates(access, settings) || !Number.isInteger(targetUserId)) return null;
  const { rows: [row] } = await pool.query(`
    SELECT u.id AS user_id, u.name, m.roles, m.removed_at, b.id AS branch_id, b.name AS branch_name, b.read_only
    FROM team_project_members m JOIN users u ON u.id = m.user_id
    JOIN branches b ON b.project_id = m.project_id AND b.owner_user_id = m.user_id
    WHERE m.project_id = $1 AND m.user_id = $2`, [projectId, targetUserId]);
  if (!row) return null;
  if (row.removed_at && !access.isTeacher) return null;
  const { rows } = await pool.query('SELECT path, content FROM working_files WHERE branch_id = $1 ORDER BY path', [row.branch_id]);
  return {
    member: { id: row.user_id, name: row.name, roles: row.roles, removed: !!row.removed_at },
    branch: { id: row.branch_id, name: row.branch_name, read_only: row.read_only },
    files: Object.fromEntries(rows.map(r => [r.path, r.content])),
  };
}

module.exports = { projectSettings, teammateViewOn, canViewTeammates, setTeammateView, teammateBranch };
