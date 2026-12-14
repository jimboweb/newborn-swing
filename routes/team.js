// Student team projects (briefs/newborn-swing-brief-milestone-4-student-branch.md).
//
// Every /team/:id route first loads the caller's membership of that project.
// Anyone who was never a member gets 404, teachers included (they use
// /admin/teams). A removed member can still open the team home and their
// branch, read-only; every write refuses them with 403.
//
// Branch routes have no branch id in them: they always act on the caller's
// own branch, so another student's branch can't be reached from here.
const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const team = require('../lib/team');

router.use(requireAuth);

const notFound = res => res.status(404).send('Team project not found');

// JSON for an inline <script>: no "<" at all, so nothing can close the tag.
const inlineJson = value => JSON.stringify(value).replace(/</g, '\\u003c');

function apiError(res, err, next) {
  if (err instanceof team.TeamForbidden) return res.status(403).json({ error: err.message });
  if (err instanceof team.TeamError) {
    const status = err.code === 'not_found' ? 404 : err.code === 'conflict' ? 409 : 400;
    return res.status(status).json({ error: err.message });
  }
  next(err);
}

// GET /team: straight to the project if there's one, else a short list.
router.get('/', async (req, res, next) => {
  try {
    const projects = await team.listStudentProjects(req.user.id);
    if (projects.length === 1) return res.redirect(`/team/${projects[0].id}`);
    res.render('team-list', { user: req.user, projects });
  } catch (err) { next(err); }
});

// Loads req.team (the caller's membership) or answers 404.
router.use('/:id', async (req, res, next) => {
  try {
    const projectId = Number(req.params.id);
    const ctx = Number.isInteger(projectId) && projectId > 0 ? await team.membership(projectId, req.user.id) : null;
    if (!ctx) return notFound(res);
    req.team = ctx;
    next();
  } catch (err) { next(err); }
});

// GET /team/:id: the team home.
router.get('/:id', async (req, res, next) => {
  try {
    const ctx = req.team;
    const home = await team.teamHome(ctx);
    res.render('team-home', {
      user: req.user,
      project: ctx.project,
      branch: ctx.branch,
      readOnlyText: ctx.readOnlyReason ? team.READ_ONLY_TEXT[ctx.readOnlyReason] : null,
      ...home,
      prStatusText: team.PR_STATUS_TEXT,
      mainFilesJson: inlineJson(home.mainFiles),
    });
  } catch (err) { next(err); }
});

// GET /team/:id/branch: the project IDE on the caller's working files.
router.get('/:id/branch', async (req, res, next) => {
  try {
    const ctx = req.team;
    if (!ctx.branch) return notFound(res);
    const { headFiles, workingFiles } = await team.branchChanges(ctx);
    const pr = await team.latestPullRequest(ctx.branch.id);
    // working_files has no id column; the IDE keys files by a number, so
    // number them here. The server only ever goes by path.
    const files = Object.keys(workingFiles).sort().map((path, i) => ({ id: i + 1, path, content: workingFiles[path] }));
    res.render('web-ide', {
      project: { id: ctx.project.id, title: `${ctx.project.title} · my branch` },
      filesJson: inlineJson(files),
      cardCode: null,
      readonly: !!ctx.readOnlyReason,
      menuPublicId: null,
      menuJson: '[]',
      canEditMenu: false,
      sitePanel: null,
      team: {
        projectId: ctx.project.id,
        base: `/team/${ctx.project.id}/branch`,
        branchName: ctx.branch.name,
        headFiles,
        pr: pr && { status: pr.status, updated_at: pr.updated_at },
        readOnlyText: ctx.readOnlyReason ? team.READ_ONLY_TEXT[ctx.readOnlyReason] : null,
        minMessage: team.MIN_MESSAGE,
        maxMessage: team.MAX_MESSAGE,
      },
    });
  } catch (err) { next(err); }
});

// POST /team/:id/branch/files { path }: a new empty file.
router.post('/:id/branch/files', async (req, res, next) => {
  try {
    res.json(await team.createWorkingFile(req.team, (req.body || {}).path));
  } catch (err) { apiError(res, err, next); }
});

// PATCH /team/:id/branch/files/:path { content } autosaves; { path } renames.
router.patch('/:id/branch/files/:path', async (req, res, next) => {
  try {
    const body = req.body || {};
    if (body.content !== undefined) {
      await team.saveWorkingFile(req.team, req.params.path, body.content);
      return res.json({ ok: true });
    }
    if (body.path !== undefined) {
      return res.json({ ok: true, ...(await team.renameWorkingFile(req.team, req.params.path, body.path)) });
    }
    res.status(400).json({ error: 'Provide content or path' });
  } catch (err) { apiError(res, err, next); }
});

router.delete('/:id/branch/files/:path', async (req, res, next) => {
  try {
    await team.deleteWorkingFile(req.team, req.params.path);
    res.json({ ok: true });
  } catch (err) { apiError(res, err, next); }
});

// GET /team/:id/branch/changes: changed files with both versions, for the
// Propose dialog.
router.get('/:id/branch/changes', async (req, res, next) => {
  try {
    const { changes } = await team.branchChanges(req.team);
    res.json({ changes });
  } catch (err) { apiError(res, err, next); }
});

// POST /team/:id/branch/propose { message }
router.post('/:id/branch/propose', async (req, res, next) => {
  try {
    const { pr, headFiles } = await team.propose({
      projectId: req.team.project.id, userId: req.user.id, message: (req.body || {}).message,
    });
    res.json({ pr: { status: pr.status, updated_at: pr.updated_at }, headFiles });
  } catch (err) { apiError(res, err, next); }
});

module.exports = router;
