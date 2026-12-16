// Reviewing and merging pull requests
// (briefs/newborn-swing-brief-milestone-5-review-merge.md).
//
// The most important rule (brief section 1): a merge with any conflict is
// never committed, and its result is never written to main or to anyone's
// working files. mergeFiles leaves conflicted paths out of its result, so
// saving it would delete those files. Nothing in this file writes to
// working_files at all.
//
// Every permission is checked here, on the server, inside the transaction
// that acts on it; the pages only hide buttons for convenience.
const pool = require('../../db');
const { withClient, createCommit, readCommitFiles } = require('./store');
const { mergeFiles } = require('./merge');
const { TeamError } = require('./setup');
const { TeamForbidden, ACTIVE_PR, getPullRequest, pullRequestFiles } = require('./branch');
const { finishTasksForPr } = require('./tasks');

const MAX_COMMENT = 2000;

// The decision events: the last one a reviewer made on a pull request records
// the head commit they decided on (data.head_commit_id), for the Updated tag.
const DECISION_EVENTS = ['pr_merged', 'pr_changes_requested', 'pr_declined'];

function reviewError(message, code) {
  const err = new TeamError(message);
  err.code = code;
  return err;
}

const MAIN_MOVED = 'Main changed while you were reviewing. Look again.';
const PR_MOVED = 'This pull request changed while you were reviewing. Look again.';
const NEEDS_PULL = "Needs pull by author: this change conflicts with main, so it can't be merged until its author pulls main into their branch.";

// ── Who can do what (brief section 3) ──

// The caller's access to a team project's pull requests, or null (routes
// answer 404). Teachers can see every project; a student must have been a
// member (a removed member keeps read-only access to their own pull requests).
async function reviewAccess(projectId, user, db = pool) {
  if (!user || !Number.isInteger(projectId) || projectId <= 0) return null;
  const { rows: [project] } = await db.query(
    'SELECT id, title, kind, main_branch_id FROM team_projects WHERE id = $1', [projectId]
  );
  if (!project) return null;
  const { rows: [u] } = await db.query('SELECT role FROM users WHERE id = $1', [user.id]);
  if (!u) return null;
  if (u.role === 'teacher') return { userId: user.id, isTeacher: true, project, roles: [], removed: false };
  const { rows: [m] } = await db.query(
    'SELECT roles, removed_at FROM team_project_members WHERE project_id = $1 AND user_id = $2', [projectId, user.id]
  );
  if (!m) return null;
  return { userId: user.id, isTeacher: false, project, roles: m.roles, removed: !!m.removed_at };
}

const isReviewer = a => a.isTeacher || (!a.removed && a.roles.includes('reviewer'));
const canSeeQueue = isReviewer;
const canComment = a => a.isTeacher || !a.removed;
const canView = (a, pr) => a.isTeacher || !a.removed || pr.author_id === a.userId;

// Why this caller can't approve, ask for changes or decline this pull request
// right now, or null if they can.
function decisionBlock(a, pr) {
  if (!isReviewer(a)) return 'Only reviewers and the teacher can review pull requests.';
  if (pr.author_id === a.userId) return "You can't review your own pull request.";
  if (pr.status === 'merged') return 'This pull request was already merged.';
  if (pr.status === 'declined') return a.isTeacher ? 'This pull request was declined. Reopen it first.' : 'This pull request was declined.';
  if (pr.status === 'changes_requested' && !a.isTeacher) {
    return 'Changes were already requested. It comes back for review when its author proposes again.';
  }
  return null;
}

// Why the teacher can't reopen this pull request, or null if they can.
// (The one-active-pull-request-per-branch check needs the database; it's
// made in reopen() itself.)
function reopenBlock(a, pr) {
  if (!a.isTeacher) return 'Only the teacher can reopen a declined pull request.';
  if (pr.status !== 'declined') return 'Only a declined pull request can be reopened.';
  return null;
}

// ── Merging, in memory ──

async function mainHead(projectId, db = pool) {
  const { rows: [main] } = await db.query(
    'SELECT b.* FROM branches b JOIN team_projects p ON p.main_branch_id = b.id WHERE p.id = $1', [projectId]
  );
  return main;
}

// What main would be after merging this pull request into main's head
// mainHeadId. Never saved by this function. Returns
//   { fastForward, conflicts: [...], files }  — files is null when there
// are conflicts, so a conflicted result can't be used by mistake.
// mainFiles may be passed in when the caller already has them.
async function mergePreview(pr, mainHeadId, db = pool, mainFiles = null) {
  const head = pr.head_commit_id ? await readCommitFiles(pr.head_commit_id, db) : {};
  if (mainHeadId === pr.base_commit_id) return { fastForward: true, conflicts: [], files: head };
  const base = pr.base_commit_id ? await readCommitFiles(pr.base_commit_id, db) : {};
  const ours = mainFiles || (mainHeadId ? await readCommitFiles(mainHeadId, db) : {});
  const { files, conflicts } = mergeFiles(base, ours, head);
  return { fastForward: false, conflicts, files: conflicts.length ? null : files };
}

// ── Threads and unread counts ──

// Comments and decisions by others since the user last opened each pull
// request's thread: { prId: n }.
async function unreadCounts(prIds, userId, db = pool) {
  if (!prIds.length) return {};
  const { rows } = await db.query(`
    SELECT pr.id,
      (SELECT COUNT(*) FROM pr_comments c WHERE c.pr_id = pr.id AND c.author_id IS DISTINCT FROM $2
         AND (r.last_read_at IS NULL OR c.created_at > r.last_read_at))
    + (SELECT COUNT(*) FROM pr_reviews v WHERE v.pr_id = pr.id AND v.reviewer_id IS DISTINCT FROM $2
         AND (r.last_read_at IS NULL OR v.created_at > r.last_read_at)) AS n
    FROM pull_requests pr LEFT JOIN pr_reads r ON r.pr_id = pr.id AND r.user_id = $2
    WHERE pr.id = ANY($1)`, [prIds, userId]);
  return Object.fromEntries(rows.map(r => [r.id, Number(r.n)]));
}

async function markRead(prId, userId, db = pool) {
  await db.query(`
    INSERT INTO pr_reads (pr_id, user_id, last_read_at) VALUES ($1, $2, NOW())
    ON CONFLICT (pr_id, user_id) DO UPDATE SET last_read_at = GREATEST(pr_reads.last_read_at, EXCLUDED.last_read_at)`,
  [prId, userId]);
}

async function lastReadAt(prId, userId, db = pool) {
  const { rows: [r] } = await db.query('SELECT last_read_at FROM pr_reads WHERE pr_id = $1 AND user_id = $2', [prId, userId]);
  return r ? r.last_read_at : null;
}

// Students see "Teacher" for the teacher, as in the timeline.
const displayName = (name, role) => (role === 'teacher' ? 'Teacher' : (name || 'Someone'));

// Every comment and decision on a pull request, oldest first.
async function prThread(prId, db = pool) {
  const { rows } = await db.query(`
    SELECT 'comment' AS kind, c.id, c.author_id AS user_id, c.body, NULL AS decision, c.created_at, u.name, u.role
      FROM pr_comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.pr_id = $1
    UNION ALL
    SELECT 'decision', v.id, v.reviewer_id, v.body, v.decision, v.created_at, u.name, u.role
      FROM pr_reviews v LEFT JOIN users u ON u.id = v.reviewer_id WHERE v.pr_id = $1
    ORDER BY created_at, id`, [prId]);
  return rows.map(r => ({ ...r, who: displayName(r.name, r.role) }));
}

const DECISION_WORDS = {
  approve: 'approved and merged this change',
  changes: 'asked for changes',
  decline: 'declined this change',
  reopen: 'reopened this pull request',
};

// The latest decision of one kind, for the comment pinned under the banner.
async function latestDecision(prId, decision, db = pool) {
  const { rows: [r] } = await db.query(`
    SELECT v.body, v.created_at, u.name, u.role FROM pr_reviews v LEFT JOIN users u ON u.id = v.reviewer_id
    WHERE v.pr_id = $1 AND v.decision = $2 ORDER BY v.created_at DESC, v.id DESC LIMIT 1`, [prId, decision]);
  return r ? { who: displayName(r.name, r.role), body: r.body, at: r.created_at } : null;
}

// ── The review queue (brief section 4) ──

async function reviewQueue(access) {
  const projectId = access.project.id;
  const main = await mainHead(projectId);
  const mainFiles = main && main.head_commit_id ? await readCommitFiles(main.head_commit_id) : {};
  const { rows: prs } = await pool.query(`
    SELECT pr.*, u.name AS author_name FROM pull_requests pr LEFT JOIN users u ON u.id = pr.author_id
    WHERE pr.project_id = $1 AND pr.status = 'open' ORDER BY pr.created_at, pr.id`, [projectId]);
  const unread = await unreadCounts(prs.map(p => p.id), access.userId);
  const { rows: decided } = await pool.query(`
    SELECT DISTINCT ON (pr_id) pr_id, data->>'head_commit_id' AS head
    FROM team_events WHERE project_id = $1 AND actor_id = $2 AND type = ANY($3) AND pr_id IS NOT NULL
    ORDER BY pr_id, created_at DESC, id DESC`, [projectId, access.userId, DECISION_EVENTS]);
  const lastHead = Object.fromEntries(decided.map(d => [d.pr_id, d.head]));

  for (const pr of prs) {
    pr.filesChanged = (await pullRequestFiles(pr)).length;
    pr.unread = unread[pr.id] || 0;
    pr.updated = Object.prototype.hasOwnProperty.call(lastHead, pr.id) && String(lastHead[pr.id]) !== String(pr.head_commit_id);
    pr.needsPull = (await mergePreview(pr, main && main.head_commit_id, pool, mainFiles)).conflicts.length > 0;
    pr.mine = pr.author_id === access.userId;
  }
  return prs;
}

// ── The pull request page (brief section 5) ──

// Everything the page shows. Opening it marks the thread read for the caller.
async function pullRequestPage(access, prId) {
  const pr = await getPullRequest(access.project.id, prId);
  if (!pr) return null;
  if (!canView(access, pr)) throw new TeamForbidden("You can't view this pull request.");
  const main = await mainHead(access.project.id);
  const mainHeadId = main ? main.head_commit_id : null;
  const mainFiles = mainHeadId ? await readCommitFiles(mainHeadId) : {};
  // The merged and declined ones aren't merged again; their preview is moot.
  const preview = pr.status === 'merged' ? null : await mergePreview(pr, mainHeadId, pool, mainFiles);
  const { rows: [author] } = await pool.query('SELECT name FROM users WHERE id = $1', [pr.author_id]);
  const thread = await prThread(pr.id);
  await markRead(pr.id, access.userId);
  const block = decisionBlock(access, pr);
  return {
    pr,
    authorName: author ? author.name : 'Unknown',
    mainHeadId,
    mainFiles,
    withChange: preview && preview.files,
    needsPull: !!(preview && preview.conflicts.length),
    conflictPaths: preview ? preview.conflicts.map(c => c.path) : [],
    thread,
    canComment: canComment(access),
    canDecide: !block,
    decisionBlock: block,
    canReopen: !reopenBlock(access, pr),
  };
}

// ── Actions ──

function cleanComment(body, required) {
  const text = String(body == null ? '' : body).trim();
  if (required && !text) throw new TeamError('Write a comment saying what needs to change, so the author knows what to do.');
  if (text.length > MAX_COMMENT) throw new TeamError(`Keep comments under ${MAX_COMMENT} characters.`);
  return text;
}

// Locks and returns the pull request, checking it belongs to the project.
async function lockPr(db, projectId, prId) {
  const { rows: [pr] } = await db.query(
    'SELECT * FROM pull_requests WHERE id = $1 AND project_id = $2 FOR UPDATE', [prId, projectId]
  );
  if (!pr) throw reviewError('Pull request not found.', 'not_found');
  return pr;
}

async function prAuthorName(db, pr) {
  const { rows: [u] } = await db.query('SELECT name FROM users WHERE id = $1', [pr.author_id]);
  return u ? u.name : null;
}

async function prEvent(db, { projectId, actorId, type, pr, commitId = null, data = {} }) {
  await db.query(
    'INSERT INTO team_events (project_id, actor_id, type, pr_id, commit_id, data) VALUES ($1, $2, $3, $4, $5, $6)',
    [projectId, actorId, type, pr.id, commitId,
      { ...data, pr_author_id: pr.author_id, pr_author: await prAuthorName(db, pr), title: pr.message }]
  );
}

async function addComment({ projectId, prId, user, body }) {
  const text = cleanComment(body, false);
  if (!text) throw new TeamError('Write a comment first.');
  return withClient(null, async (db) => {
    const access = await reviewAccess(projectId, user, db);
    if (!access) throw reviewError('Team project not found.', 'not_found');
    const pr = await lockPr(db, projectId, prId);
    if (!canView(access, pr)) throw new TeamForbidden("You can't view this pull request.");
    if (!canComment(access)) throw new TeamForbidden('You were removed from this team, so you can read but not comment.');
    const { rows: [comment] } = await db.query(
      'INSERT INTO pr_comments (pr_id, author_id, body) VALUES ($1, $2, $3) RETURNING *', [pr.id, user.id, text]
    );
    await prEvent(db, { projectId, actorId: user.id, type: 'pr_commented', pr, data: { body: text } });
    return comment;
  });
}

// The checks every decision shares, inside the transaction.
async function startDecision(db, { projectId, prId, user, prHeadSeen }) {
  const access = await reviewAccess(projectId, user, db);
  if (!access) throw reviewError('Team project not found.', 'not_found');
  const pr = await lockPr(db, projectId, prId);
  const block = decisionBlock(access, pr);
  if (block) throw new TeamForbidden(block);
  if (prHeadSeen != null && Number(prHeadSeen) !== pr.head_commit_id) throw reviewError(PR_MOVED, 'stale');
  return { access, pr };
}

async function recordDecision(db, { pr, user, decision, body, ranProgram = false }) {
  await db.query(
    'INSERT INTO pr_reviews (pr_id, reviewer_id, decision, body, ran_program) VALUES ($1, $2, $3, $4, $5)',
    [pr.id, user.id, decision, body, ranProgram]
  );
}

// Ask for changes or decline: a comment is required.
async function decide({ projectId, prId, user, decision, comment, prHeadSeen }) {
  const kinds = {
    changes: { status: 'changes_requested', event: 'pr_changes_requested' },
    decline: { status: 'declined', event: 'pr_declined' },
  };
  const kind = kinds[decision];
  if (!kind) throw new TeamError('Unknown decision.');
  const body = cleanComment(comment, true);
  return withClient(null, async (db) => {
    const { pr } = await startDecision(db, { projectId, prId, user, prHeadSeen });
    const { rows: [updated] } = await db.query(
      'UPDATE pull_requests SET status = $2, updated_at = NOW() WHERE id = $1 RETURNING *', [pr.id, kind.status]
    );
    await recordDecision(db, { pr, user, decision, body });
    await prEvent(db, { projectId, actorId: user.id, type: kind.event, pr, data: { body, head_commit_id: pr.head_commit_id } });
    return updated;
  });
}

// Approve and merge (brief section 6). Returns { mergedCommitId,
// fastForward }. When the merge would conflict it writes nothing but a
// timeline event and throws code 'needs_pull'.
async function approveAndMerge({ projectId, prId, user, mainHeadSeen, prHeadSeen, comment, ranProgram }) {
  const body = cleanComment(comment, false);
  if (ranProgram !== true) throw new TeamError('Open the "With this change" preview before you approve.');

  const outcome = await withClient(null, async (db) => {
    // Lock order, to stay deadlock-free with Propose (author's branch, then
    // pull request): main's branch, the author's branch, the pull request.
    const main = (await db.query(
      'SELECT b.* FROM branches b JOIN team_projects p ON p.main_branch_id = b.id WHERE p.id = $1 FOR UPDATE OF b', [projectId]
    )).rows[0];
    if (!main) throw reviewError('Team project not found.', 'not_found');
    const { rows: [peek] } = await db.query('SELECT branch_id FROM pull_requests WHERE id = $1 AND project_id = $2', [prId, projectId]);
    if (!peek) throw reviewError('Pull request not found.', 'not_found');
    await db.query('SELECT id FROM branches WHERE id = $1 FOR UPDATE', [peek.branch_id]);

    const { pr } = await startDecision(db, { projectId, prId, user, prHeadSeen });
    if (mainHeadSeen == null || Number(mainHeadSeen) !== main.head_commit_id) throw reviewError(MAIN_MOVED, 'stale');

    let mergedCommitId;
    const fastForward = main.head_commit_id === pr.base_commit_id;
    if (fastForward) {
      mergedCommitId = pr.head_commit_id;
    } else {
      const preview = await mergePreview(pr, main.head_commit_id, db);
      if (preview.conflicts.length) {
        // Section 1: nothing is committed and nothing touches main or any
        // working files. Only the timeline records the refusal.
        await prEvent(db, {
          projectId, actorId: user.id, type: 'merge_blocked', pr,
          data: { head_commit_id: pr.head_commit_id, main_head: main.head_commit_id, paths: preview.conflicts.map(c => c.path) },
        });
        return { blocked: true };
      }
      const commit = await createCommit({
        projectId, branchId: main.id, files: preview.files,
        message: `Merge pull request #${pr.id}: ${pr.message}`,
        authorIds: pr.author_id ? [pr.author_id] : [],
        parentIds: [main.head_commit_id, pr.head_commit_id],
      }, db);
      mergedCommitId = commit.id;
    }

    await db.query('UPDATE branches SET head_commit_id = $2, pushed_commit_id = $2 WHERE id = $1', [main.id, mergedCommitId]);
    await db.query(
      "UPDATE pull_requests SET status = 'merged', merged_commit_id = $2, updated_at = NOW() WHERE id = $1", [pr.id, mergedCommitId]
    );
    await recordDecision(db, { pr, user, decision: 'approve', body, ranProgram: true });
    await prEvent(db, {
      projectId, actorId: user.id, type: 'pr_merged', pr, commitId: mergedCommitId,
      data: { body, head_commit_id: pr.head_commit_id, fast_forward: fastForward },
    });
    // Milestone 7: tasks linked to this pull request from Propose are done.
    await finishTasksForPr(db, { projectId, pr, actorId: user.id });
    // Fast-forward only: the author's branch now starts from main's new head,
    // so it isn't shown as behind. After a merge commit their base stays put
    // (milestone 6's Pull brings them up to date).
    if (fastForward) {
      await db.query(
        'UPDATE branches SET base_commit_id = $2 WHERE id = $1 AND head_commit_id = $3',
        [pr.branch_id, mergedCommitId, pr.head_commit_id]
      );
    }
    return { blocked: false, mergedCommitId, fastForward };
  });
  if (outcome.blocked) throw reviewError(NEEDS_PULL, 'needs_pull');
  return { mergedCommitId: outcome.mergedCommitId, fastForward: outcome.fastForward };
}

// The teacher reopens a declined pull request, unless its branch already has
// another active one (one active pull request per branch, as in milestone 4).
async function reopen({ projectId, prId, user, comment }) {
  const body = cleanComment(comment, false);
  return withClient(null, async (db) => {
    const access = await reviewAccess(projectId, user, db);
    if (!access) throw reviewError('Team project not found.', 'not_found');
    const { rows: [peek] } = await db.query('SELECT branch_id FROM pull_requests WHERE id = $1 AND project_id = $2', [prId, projectId]);
    if (!peek) throw reviewError('Pull request not found.', 'not_found');
    // Same lock Propose takes, so a proposal can't open a second one meanwhile.
    await db.query('SELECT id FROM branches WHERE id = $1 FOR UPDATE', [peek.branch_id]);
    const pr = await lockPr(db, projectId, prId);
    const block = reopenBlock(access, pr);
    if (block) throw new TeamForbidden(block);
    const { rows: [other] } = await db.query(
      'SELECT id FROM pull_requests WHERE branch_id = $1 AND id <> $2 AND status = ANY($3) LIMIT 1', [pr.branch_id, pr.id, ACTIVE_PR]
    );
    if (other) {
      throw reviewError(`This can't be reopened: its author has already proposed a newer change (pull request #${other.id}), and a branch can have only one open pull request.`, 'conflict');
    }
    const { rows: [updated] } = await db.query(
      "UPDATE pull_requests SET status = 'open', updated_at = NOW() WHERE id = $1 RETURNING *", [pr.id]
    );
    await recordDecision(db, { pr, user, decision: 'reopen', body });
    await prEvent(db, { projectId, actorId: user.id, type: 'pr_reopened', pr, data: { body } });
    return updated;
  });
}

// ── What the author sees (brief section 7) ──

// The banner and team home's view of the student's latest pull request, or
// null. Showing a "merged" notice marks it seen (it's shown once).
async function studentPrView(ctx, pr) {
  if (!pr) return null;
  const view = {
    id: pr.id,
    status: pr.status,
    url: `/team/${ctx.project.id}/pr/${pr.id}`,
    message: pr.message,
    updated_at: pr.updated_at,
    unread: (await unreadCounts([pr.id], ctx.userId))[pr.id] || 0,
    needsPull: false,
    pinned: null,
    mergedNotice: false,
  };
  if (pr.status === 'open') {
    const main = await mainHead(ctx.project.id);
    view.needsPull = (await mergePreview(pr, main && main.head_commit_id)).conflicts.length > 0;
  } else if (pr.status === 'changes_requested') {
    view.pinned = await latestDecision(pr.id, 'changes');
  } else if (pr.status === 'declined') {
    view.pinned = await latestDecision(pr.id, 'decline');
  } else if (pr.status === 'merged') {
    const seen = await lastReadAt(pr.id, ctx.userId);
    view.mergedNotice = !seen || seen < pr.updated_at;
    if (view.mergedNotice) await markRead(pr.id, ctx.userId);
  }
  return view;
}

// Pull requests on a project for the team home: everyone's, newest first,
// limited to what this member may open.
async function teamPullRequests(ctx) {
  const { rows } = await pool.query(`
    SELECT pr.id, pr.status, pr.message, pr.author_id, pr.created_at, pr.updated_at, u.name AS author_name
    FROM pull_requests pr LEFT JOIN users u ON u.id = pr.author_id
    WHERE pr.project_id = $1 ORDER BY (pr.status = ANY($2)) DESC, pr.updated_at DESC, pr.id DESC LIMIT 50`,
  [ctx.project.id, ACTIVE_PR]);
  const access = { isTeacher: false, removed: ctx.removed, userId: ctx.userId };
  const visible = rows.filter(pr => canView(access, pr));
  const unread = await unreadCounts(visible.map(p => p.id), ctx.userId);
  visible.forEach(pr => { pr.unread = unread[pr.id] || 0; });
  return visible;
}

module.exports = {
  MAX_COMMENT, DECISION_WORDS, MAIN_MOVED, PR_MOVED, NEEDS_PULL,
  reviewAccess, canSeeQueue, canComment, canView, decisionBlock, reopenBlock,
  mergePreview, unreadCounts, markRead, prThread,
  reviewQueue, pullRequestPage,
  addComment, decide, approveAndMerge, reopen,
  studentPrView, teamPullRequests,
};
