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
  removed: 'Student removed. Their branch is kept, read-only.',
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
  res.status(status).render('admin-team', {
    user: req.user, ...data, roles: team.ROLES,
    students: await team.studentsForProject(data.project.id),
    pullRequests: await team.listPullRequests(data.project.id),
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

router.get('/:id/branches/:branchId', async (req, res, next) => {
  try {
    const projectId = id(req.params.id);
    const data = projectId && await team.getBranch(projectId, id(req.params.branchId));
    if (!data) return res.status(404).send('Branch not found');
    const { rows: [project] } = await pool.query('SELECT id, title FROM team_projects WHERE id = $1', [projectId]);
    res.render('admin-team-branch', { user: req.user, project, ...data });
  } catch (err) { next(err); }
});

// A pull request's changes against its base commit, read-only (milestone 4).
// Approving, declining and merging come in milestone 5.
router.get('/:id/pulls/:prId', async (req, res, next) => {
  try {
    const projectId = id(req.params.id);
    const pr = projectId && await team.getPullRequest(projectId, id(req.params.prId));
    if (!pr) return res.status(404).send('Pull request not found');
    const { rows: [project] } = await pool.query('SELECT id, title FROM team_projects WHERE id = $1', [projectId]);
    res.render('admin-team-pr', {
      user: req.user, project, pr, prStatusText: team.PR_STATUS_TEXT,
      // No "<" at all, so nothing in a file can close the <script> tag.
      filesJson: JSON.stringify(pr.files).replace(/</g, '\\u003c'),
    });
  } catch (err) { next(err); }
});

module.exports = router;
