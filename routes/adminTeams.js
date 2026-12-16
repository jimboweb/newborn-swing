// Teacher setup for team projects (briefs/newborn-swing-brief-milestone-3-team-core.md,
// section 6). Every route is teacher-only: requireTeacher answers 403 to
// students and anyone signed out, including direct calls.
const express = require('express');
const router = express.Router();
const { requireTeacher } = require('../middleware/auth');
const pool = require('../db');
const team = require('../lib/team');

router.use(requireTeacher);

const MESSAGES = {
  created: 'Team project created.',
  added: 'Student added, with their own branch.',
  readded: 'Student added back. Their branch is editable again, with their work intact.',
  roles: 'Roles updated.',
  removed: 'Student removed. Their branch is kept, read-only, and their claimed tasks are open again.',
  settings: 'Setting saved.',
};

function id(param) {
  const n = Number(param);
  return Number.isInteger(n) && n > 0 ? n : null;
}

router.get('/', async (req, res, next) => {
  try {
    res.render('admin-teams', { user: req.user, projects: await team.listProjects() });
  } catch (err) { next(err); }
});

router.get('/new', async (req, res, next) => {
  try {
    res.render('admin-team-new', {
      user: req.user, error: null, directories: await team.listDirectories(),
      form: { title: '', listing_directory_id: '', files: team.DEFAULT_STARTER },
    });
  } catch (err) { next(err); }
});

router.post('/', async (req, res, next) => {
  const body = req.body || {};
  const files = {};
  for (const path of Object.keys(team.DEFAULT_STARTER)) files[path] = typeof body[`file_${path}`] === 'string' ? body[`file_${path}`] : '';
  const form = { title: body.title || '', listing_directory_id: body.listing_directory_id || '', files };
  try {
    const project = await team.createProject({
      title: form.title,
      kind: body.kind || 'html',
      listingDirectoryId: id(form.listing_directory_id),
      starterFiles: files,
      teacherId: req.user.id,
    });
    res.redirect(`/admin/teams/${project.id}?msg=created`);
  } catch (err) {
    if (!(err instanceof team.TeamError)) return next(err);
    res.status(400).render('admin-team-new', { user: req.user, error: err.message, directories: await team.listDirectories(), form });
  }
});

async function renderProject(req, res, status, error) {
  const data = await team.getProject(id(req.params.id));
  if (!data) return res.status(404).send('Team project not found');
  const pullRequests = await team.listPullRequests(data.project.id);
  // Milestone 7: Undone tags and Undo links, the task board and the setting.
  const undone = await team.undonePrIds(data.project.id);
  pullRequests.forEach(pr => { pr.undone = undone.has(pr.id); });
  const mergedPrs = new Set(pullRequests.filter(pr => pr.status === 'merged').map(pr => pr.id));
  res.status(status).render('admin-team', {
    user: req.user, ...data, roles: team.ROLES,
    students: await team.studentsForProject(data.project.id),
    pullRequests,
    undoable: new Set([...mergedPrs].filter(prId => !undone.has(prId))),
    tasks: await team.listTasks(data.project.id, req.user),
    taskLimits: { title: team.MAX_TASK_TITLE, notes: team.MAX_TASK_NOTES },
    assignable: await team.assignableMembers(data.project.id),
    teammateView: team.teammateViewOn(data.project.settings || {}),
    prStatusText: team.PR_STATUS_TEXT,
    message: MESSAGES[req.query.msg] || null, error,
  });
}

router.get('/:id', async (req, res, next) => {
  try { await renderProject(req, res, 200, null); } catch (err) { next(err); }
});

// Runs a member change, then back to the project page (or shows its error).
function memberAction(fn, msg) {
  return async (req, res, next) => {
    const projectId = id(req.params.id);
    if (!projectId) return res.status(404).send('Team project not found');
    try {
      const result = await fn(projectId, req);
      const code = typeof msg === 'function' ? msg(result) : msg;
      res.redirect(`/admin/teams/${projectId}?msg=${code}#members`);
    } catch (err) {
      if (!(err instanceof team.TeamError)) return next(err);
      try { await renderProject(req, res, 400, err.message); } catch (e) { next(e); }
    }
  };
}

router.post('/:id/members', memberAction(
  (projectId, req) => team.addMember({ projectId, userId: id(req.body.user_id), actorId: req.user.id }),
  result => (result.readded ? 'readded' : 'added')
));

router.post('/:id/members/:userId/roles', memberAction(
  (projectId, req) => team.setRoles({ projectId, userId: id(req.params.userId), roles: [].concat(req.body.roles || []), actorId: req.user.id }),
  'roles'
));

router.post('/:id/members/:userId/remove', memberAction(
  (projectId, req) => team.removeMember({ projectId, userId: id(req.params.userId), actorId: req.user.id }),
  'removed'
));

// Milestone 7: "Teammates can view each other's branches" (settings.teammate_view).
router.post('/:id/settings', async (req, res, next) => {
  const projectId = id(req.params.id);
  if (!projectId) return res.status(404).send('Team project not found');
  try {
    await team.setTeammateView({ projectId, on: (req.body || {}).teammate_view === 'on', actorId: req.user.id });
    res.redirect(`/admin/teams/${projectId}?msg=settings#settings`);
  } catch (err) {
    if (!(err instanceof team.TeamError)) return next(err);
    res.status(404).send(err.message);
  }
});

router.get('/:id/branches/:branchId', async (req, res, next) => {
  try {
    const projectId = id(req.params.id);
    const data = projectId && await team.getBranch(projectId, id(req.params.branchId));
    if (!data) return res.status(404).send('Branch not found');
    const { rows: [project] } = await pool.query('SELECT id, title FROM team_projects WHERE id = $1', [projectId]);
    res.render('admin-team-branch', { user: req.user, project, ...data });
  } catch (err) { next(err); }
});

// Milestone 4's read-only pull request page is now the shared review page.
router.get('/:id/pulls/:prId', (req, res) => {
  const projectId = id(req.params.id), prId = id(req.params.prId);
  if (!projectId || !prId) return res.status(404).send('Pull request not found');
  res.redirect(`/team/${projectId}/pr/${prId}`);
});

module.exports = router;
