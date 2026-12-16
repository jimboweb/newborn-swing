// Student team projects (briefs/newborn-swing-brief-milestone-4-student-branch.md).
//
// Every /team/:id route first loads the caller's membership of that project.
// Anyone who was never a member gets 404. A removed member can still open the
// team home and their branch, read-only; every write refuses them with 403.
//
// Review routes (milestone 5: /team/:id/reviews and /team/:id/pr/...) are
// also open to the teacher, who isn't a member; every other route is for
// members only. Who may review, comment or view is checked in
// lib/team/review.js on every request.
//
// Branch routes have no branch id in them: they always act on the caller's
// own branch, so another student's branch can't be changed from here.
//
// Milestone 7 adds:
// - the task board (/team/:id/tasks...), open to members and the teacher,
//   with each action's permission checked in lib/team/tasks.js;
// - undo of a merged pull request (/team/:id/pr/:prId/undo), teacher only;
// - a read-only view of a teammate's branch (/team/:id/members/:userId/branch),
//   allowed by lib/team/view.js: the teacher, reviewers, or every current
//   member when the teacher turns the setting on. Unknown or not allowed: 404.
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
    if (err.code === 'not_found') return res.status(404).json({ error: err.message });
    if (err.code === 'stale') return res.status(409).json({ error: err.message, reload: true });
    if (err.code === 'needs_pull') return res.status(409).json({ error: err.message, needsPull: true });
    if (err.code === 'restart') return res.status(409).json({ error: err.message, restart: true });
    if (err.code === 'undo_conflict') return res.status(409).json({ error: err.message, conflicts: err.paths || [] });
    if (err.code === 'conflict') return res.status(409).json({ error: err.message });
    return res.status(400).json({ error: err.message });
  }
  next(err);
}

// Same, for pages: a short plain-text answer.
function pageError(res, err, next) {
  if (err instanceof team.TeamForbidden) return res.status(403).send(err.message);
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

// Loads req.access (review access: members and the teacher) and req.team
// (the caller's membership, null for the teacher), or answers 404.
router.use('/:id', async (req, res, next) => {
  try {
    const projectId = Number(req.params.id);
    if (!Number.isInteger(projectId) || projectId <= 0) return notFound(res);
    const access = await team.reviewAccess(projectId, req.user);
    if (!access) return notFound(res);
    req.access = access;
    req.team = access.isTeacher ? null : await team.membership(projectId, req.user.id);
    if (!access.isTeacher && !req.team) return notFound(res);
    next();
  } catch (err) { next(err); }
});

// Member-only routes: the team home and the branch.
function memberOnly(req, res, next) {
  if (!req.team) return notFound(res);
  next();
}

// GET /team/:id: the team home.
router.get('/:id', memberOnly, async (req, res, next) => {
  try {
    const ctx = req.team;
    const home = await team.teamHome(ctx);
    const settings = await team.projectSettings(ctx.project.id);
    const pullRequests = await team.teamPullRequests(ctx);
    const undone = await team.undonePrIds(ctx.project.id);
    pullRequests.forEach(p => { p.undone = undone.has(p.id); });
    res.render('team-home', {
      user: req.user,
      project: ctx.project,
      branch: ctx.branch,
      readOnlyText: ctx.readOnlyReason ? team.READ_ONLY_TEXT[ctx.readOnlyReason] : null,
      ...home,
      myPr: await team.studentPrView(ctx, home.pr),
      pullRequests,
      canReview: team.canSeeQueue(req.access),
      // Milestone 7: the task board and View branch links.
      tasks: await team.listTasks(ctx.project.id, req.user),
      taskLimits: { title: team.MAX_TASK_TITLE, notes: team.MAX_TASK_NOTES },
      canAddTasks: !ctx.removed,
      canViewBranches: team.canViewTeammates(req.access, settings),
      prStatusText: team.PR_STATUS_TEXT,
      mainFilesJson: inlineJson(home.mainFiles),
    });
  } catch (err) { next(err); }
});

// GET /team/:id/branch: the project IDE on the caller's working files.
router.get('/:id/branch', memberOnly, async (req, res, next) => {
  try {
    const ctx = req.team;
    if (!ctx.branch) return notFound(res);
    const { headFiles, workingFiles, baseFiles } = await team.branchChanges(ctx);
    const pr = await team.studentPrView(ctx, await team.latestPullRequest(ctx.branch.id));
    // Main's new changes, for the Pull banner (milestone 6). Read-only
    // branches can't pull, so they don't get one.
    const behind = ctx.readOnlyReason ? null : await team.newChanges(ctx);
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
        // Main's version from the last pull, when the branch has pulled since
        // its last proposal: files that match it came from main.
        baseFiles,
        behind: behind && behind.behind ? behind : null,
        justPulled: req.query.pulled === '1',
        pr,
        readOnlyText: ctx.readOnlyReason ? team.READ_ONLY_TEXT[ctx.readOnlyReason] : null,
        minMessage: team.MIN_MESSAGE,
        maxMessage: team.MAX_MESSAGE,
      },
    });
  } catch (err) { next(err); }
});

// POST /team/:id/branch/files { path }: a new empty file.
router.post('/:id/branch/files', memberOnly, async (req, res, next) => {
  try {
    res.json(await team.createWorkingFile(req.team, (req.body || {}).path));
  } catch (err) { apiError(res, err, next); }
});

// PATCH /team/:id/branch/files/:path { content } autosaves; { path } renames.
router.patch('/:id/branch/files/:path', memberOnly, async (req, res, next) => {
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

router.delete('/:id/branch/files/:path', memberOnly, async (req, res, next) => {
  try {
    await team.deleteWorkingFile(req.team, req.params.path);
    res.json({ ok: true });
  } catch (err) { apiError(res, err, next); }
});

// POST /team/:id/branch/pull: merge main into the caller's branch. Answers
// { pulled }, { upToDate }, or { conflicts, mainHead, token } for the
// conflict screen (nothing is written when there are conflicts).
router.post('/:id/branch/pull', memberOnly, async (req, res, next) => {
  try {
    res.json(await team.startPull({ projectId: req.team.project.id, userId: req.user.id }));
  } catch (err) { apiError(res, err, next); }
});

// POST /team/:id/branch/pull/resolve { mainHead, token, resolutions }
router.post('/:id/branch/pull/resolve', memberOnly, async (req, res, next) => {
  try {
    const body = req.body || {};
    res.json(await team.resolvePull({
      projectId: req.team.project.id, userId: req.user.id,
      mainHead: body.mainHead, token: body.token, resolutions: body.resolutions,
    }));
  } catch (err) { apiError(res, err, next); }
});

// GET /team/:id/branch/changes: changed files with both versions, for the
// Propose dialog.
router.get('/:id/branch/changes', memberOnly, async (req, res, next) => {
  try {
    const { changes } = await team.branchChanges(req.team);
    // The caller's claimed tasks, for "This finishes task:" (milestone 7).
    const latest = await team.latestPullRequest(req.team.branch && req.team.branch.id);
    const tasks = await team.myClaimedTasks(req.team.project.id, req.user.id, latest && latest.id);
    res.json({ changes, tasks });
  } catch (err) { apiError(res, err, next); }
});

// POST /team/:id/branch/propose { message }
router.post('/:id/branch/propose', memberOnly, async (req, res, next) => {
  try {
    const body = req.body || {};
    const { pr, headFiles } = await team.propose({
      projectId: req.team.project.id, userId: req.user.id, message: body.message, taskId: body.taskId,
    });
    res.json({ pr: await team.studentPrView(req.team, pr), headFiles });
  } catch (err) { apiError(res, err, next); }
});

// ── Review and merge (milestone 5) ──

const prId = req => {
  const n = Number(req.params.prId);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// The way back from review pages: the teacher's project page, or the team home.
const backLink = (req) => (req.access.isTeacher
  ? { href: `/admin/teams/${req.access.project.id}#pull-requests`, text: req.access.project.title }
  : { href: `/team/${req.access.project.id}`, text: req.access.project.title });

// GET /team/:id/reviews: open pull requests, oldest first.
router.get('/:id/reviews', async (req, res, next) => {
  try {
    if (!team.canSeeQueue(req.access)) return res.status(403).send('Only reviewers and the teacher can see the review queue.');
    res.render('team-reviews', {
      user: req.user, project: req.access.project, isTeacher: req.access.isTeacher, back: backLink(req),
      prs: await team.reviewQueue(req.access),
    });
  } catch (err) { next(err); }
});

// GET /team/:id/pr/:prId: the one pull request page.
router.get('/:id/pr/:prId', async (req, res, next) => {
  try {
    const id = prId(req);
    const page = id && await team.pullRequestPage(req.access, id);
    if (!page) return res.status(404).send('Pull request not found');
    const undone = await team.isUndone(req.access.project.id, page.pr.id);
    res.render('team-pr', {
      undone,
      canUndo: !team.undoBlock(req.access, page.pr, undone),
      user: req.user, project: req.access.project, isTeacher: req.access.isTeacher, back: backLink(req),
      canSeeQueue: team.canSeeQueue(req.access),
      ...page,
      prStatusText: team.PR_STATUS_TEXT,
      decisionWords: team.DECISION_WORDS,
      maxComment: team.MAX_COMMENT,
      pageJson: inlineJson({
        projectId: req.access.project.id,
        prId: page.pr.id,
        prHead: page.pr.head_commit_id,
        mainHead: page.mainHeadId,
        files: page.pr.files,
        mainFiles: page.mainFiles,
        withChange: page.withChange,
      }),
    });
  } catch (err) { pageError(res, err, next); }
});

router.post('/:id/pr/:prId/comments', async (req, res, next) => {
  try {
    await team.addComment({ projectId: req.access.project.id, prId: prId(req), user: req.user, body: (req.body || {}).body });
    res.json({ ok: true });
  } catch (err) { apiError(res, err, next); }
});

router.post('/:id/pr/:prId/approve', async (req, res, next) => {
  try {
    const body = req.body || {};
    const result = await team.approveAndMerge({
      projectId: req.access.project.id, prId: prId(req), user: req.user,
      mainHeadSeen: body.mainHead, prHeadSeen: body.prHead, comment: body.comment, ranProgram: body.ranProgram === true,
    });
    res.json({ ok: true, ...result });
  } catch (err) { apiError(res, err, next); }
});

for (const decision of ['changes', 'decline']) {
  router.post(`/:id/pr/:prId/${decision}`, async (req, res, next) => {
    try {
      const body = req.body || {};
      await team.decide({
        projectId: req.access.project.id, prId: prId(req), user: req.user, decision, comment: body.comment, prHeadSeen: body.prHead,
      });
      res.json({ ok: true });
    } catch (err) { apiError(res, err, next); }
  });
}

router.post('/:id/pr/:prId/reopen', async (req, res, next) => {
  try {
    await team.reopen({ projectId: req.access.project.id, prId: prId(req), user: req.user, comment: (req.body || {}).comment });
    res.json({ ok: true });
  } catch (err) { apiError(res, err, next); }
});

// ── Undo (milestone 7, teacher only) ──

// GET /team/:id/pr/:prId/undo: what undoing would change in main now, for
// the confirmation dialog: { mainHead, conflicts, changes }. Writes nothing.
router.get('/:id/pr/:prId/undo', async (req, res, next) => {
  try {
    res.json(await team.undoPreview({ projectId: req.access.project.id, prId: prId(req), user: req.user }));
  } catch (err) { apiError(res, err, next); }
});

// POST /team/:id/pr/:prId/undo { mainHead }
router.post('/:id/pr/:prId/undo', async (req, res, next) => {
  try {
    const result = await team.undoPullRequest({
      projectId: req.access.project.id, prId: prId(req), user: req.user, mainHeadSeen: (req.body || {}).mainHead,
    });
    res.json({ ok: true, ...result });
  } catch (err) { apiError(res, err, next); }
});

// ── Task board (milestone 7) ──
// Open to members and the teacher; every permission is checked in
// lib/team/tasks.js. Removed members get 403 on every change.

const taskId = req => {
  const n = Number(req.params.taskId);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const taskArgs = req => ({ projectId: req.access.project.id, taskId: taskId(req), user: req.user });

router.post('/:id/tasks', async (req, res, next) => {
  try {
    const body = req.body || {};
    const task = await team.addTask({ projectId: req.access.project.id, user: req.user, title: body.title, notes: body.notes });
    res.json({ ok: true, id: task.id });
  } catch (err) { apiError(res, err, next); }
});

router.patch('/:id/tasks/:taskId', async (req, res, next) => {
  try {
    const body = req.body || {};
    await team.editTask({ ...taskArgs(req), title: body.title, notes: body.notes });
    res.json({ ok: true });
  } catch (err) { apiError(res, err, next); }
});

router.post('/:id/tasks/:taskId/assign', async (req, res, next) => {
  try {
    await team.assignTask({ ...taskArgs(req), assigneeId: (req.body || {}).userId });
    res.json({ ok: true });
  } catch (err) { apiError(res, err, next); }
});

const TASK_ACTIONS = { claim: 'claimTask', unclaim: 'unclaimTask', done: 'finishTask', reopen: 'reopenTask' };
for (const [action, fn] of Object.entries(TASK_ACTIONS)) {
  router.post(`/:id/tasks/:taskId/${action}`, async (req, res, next) => {
    try {
      await team[fn](taskArgs(req));
      res.json({ ok: true });
    } catch (err) { apiError(res, err, next); }
  });
}

router.delete('/:id/tasks/:taskId', async (req, res, next) => {
  try {
    await team.deleteTask(taskArgs(req));
    res.json({ ok: true });
  } catch (err) { apiError(res, err, next); }
});

// ── Viewing a teammate's branch (milestone 7) ──

// GET /team/:id/members/:userId/branch: read-only files and a sandboxed
// preview. 404 unless the setting is on, or the caller is a reviewer or the
// teacher (see lib/team/view.js).
router.get('/:id/members/:userId/branch', async (req, res, next) => {
  try {
    const targetUserId = Number(req.params.userId);
    if (req.team && targetUserId === req.user.id) return res.redirect(`/team/${req.access.project.id}/branch`);
    const settings = await team.projectSettings(req.access.project.id);
    const view = await team.teammateBranch({ access: req.access, settings, projectId: req.access.project.id, targetUserId });
    if (!view) return res.status(404).send('Branch not found');
    res.render('team-branch-view', {
      user: req.user, project: req.access.project, isTeacher: req.access.isTeacher,
      back: req.access.isTeacher
        ? { href: `/admin/teams/${req.access.project.id}#members`, text: req.access.project.title }
        : { href: `/team/${req.access.project.id}`, text: req.access.project.title },
      ...view,
      filesJson: inlineJson(view.files),
    });
  } catch (err) { next(err); }
});

module.exports = router;
