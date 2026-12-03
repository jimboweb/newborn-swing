// Open specs (see briefs/open-spec-brief.md): a student writes a function
// spec with no teacher reference function, a partner asks questions (the
// author answers by editing the spec), locks it, implements it, and the
// author checks the result. The spec model lives in lib/openSpec.js, the
// test runner in lib/specRunner.js, the author check in lib/specCheck.js and
// round generation in lib/pairing.js — this file is only the
// open-spec-problem flow that strings them together.
const express = require('express');
const router = express.Router();
const pool = require('../db');
const { requireAuth, requireTeacher } = require('../middleware/auth');
const { runSpecTests, formatPyLiteral } = require('../lib/specRunner');
const {
  snapshotFromForm, releaseCheck, renderSpec, starterCode, saveSnapshot, implementationStatus, STATUS_LABELS,
} = require('../lib/openSpec');
const { marksFromForm, saveCheckMarks, KIND_LABELS } = require('../lib/specCheck');
const { generateRound } = require('../lib/pairing');

// ── Helpers ──────────────────────────────────────────────────────────────

async function loadProblem(id) {
  const { rows } = await pool.query(`SELECT * FROM problems WHERE id = $1 AND mode = 'open_spec'`, [id]);
  return rows[0] || null;
}

// Back to a page with a one-line message shown in a banner.
function redirectWithMsg(res, url, msg) {
  res.redirect(msg ? `${url}?msg=${encodeURIComponent(msg)}` : url);
}

// An implementation with what every action on it needs: the spec's author,
// the problem it belongs to, and the spec's current version.
async function loadImplementation(id) {
  const { rows } = await pool.query(
    `SELECT im.*, sp.student_id AS author_id, sp.context_id AS problem_id, sp.current_version_id,
            p.min_examples
     FROM implementations im
     JOIN specs sp ON sp.id = im.spec_id
     JOIN problems p ON p.id = sp.context_id AND sp.context_type = 'problem' AND p.mode = 'open_spec'
     WHERE im.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function loadVersion(id) {
  if (!id) return null;
  const { rows } = await pool.query('SELECT * FROM spec_versions WHERE id = $1', [id]);
  return rows[0] || null;
}

async function questionsBySpec(specIds) {
  const map = new Map(specIds.map(id => [id, []]));
  if (!specIds.length) return map;
  const { rows } = await pool.query(
    `SELECT q.*, u.name AS asker_name, v.version_no AS answered_version_no
     FROM spec_questions q JOIN users u ON u.id = q.asker_id
     LEFT JOIN spec_versions v ON v.id = q.answered_version_id
     WHERE q.spec_id = ANY($1) ORDER BY q.created_at`,
    [specIds]
  );
  for (const q of rows) map.get(q.spec_id).push(q);
  return map;
}

async function marksByImplementation(implIds) {
  const map = new Map(implIds.map(id => [id, []]));
  if (!implIds.length) return map;
  const { rows } = await pool.query(
    'SELECT * FROM check_marks WHERE implementation_id = ANY($1) ORDER BY example_ord NULLS LAST, id', [implIds]
  );
  for (const m of rows) map.get(m.implementation_id).push(m);
  return map;
}

// Inline JSON for a <script> block: escapes < so student text such as
// "</script>" can't end the block early.
function scriptJson(v) {
  return JSON.stringify(v).replace(/</g, '\\u003c');
}

const viewHelpers = { formatPyLiteral, STATUS_LABELS, KIND_LABELS, scriptJson };

// ── Student page ───────────────────────────────────────────────────────────

router.get('/problems/:id', requireAuth, async (req, res, next) => {
  try {
    const problem = await loadProblem(req.params.id);
    if (!problem) return res.status(404).send('Open-spec problem not found');

    // My spec, and everyone implementing it.
    const specResult = await pool.query(
      `SELECT sp.*, v.version_no, v.snapshot FROM specs sp
       LEFT JOIN spec_versions v ON v.id = sp.current_version_id
       WHERE sp.context_type = 'problem' AND sp.context_id = $1 AND sp.student_id = $2`,
      [problem.id, req.user.id]
    );
    const spec = specResult.rows[0] || null;
    let mySpec = null;
    if (spec) {
      const impls = await pool.query(
        `SELECT im.*, u.name AS implementer_name, v.version_no AS locked_version_no, v.snapshot AS locked_snapshot
         FROM implementations im JOIN users u ON u.id = im.student_id
         LEFT JOIN spec_versions v ON v.id = im.spec_version_id
         WHERE im.spec_id = $1 ORDER BY im.id`,
        [spec.id]
      );
      const marks = await marksByImplementation(impls.rows.map(im => im.id));
      const questions = (await questionsBySpec([spec.id])).get(spec.id);
      mySpec = {
        spec,
        snapshot: spec.snapshot,
        problems: spec.snapshot ? releaseCheck(spec.snapshot, problem.min_examples || 1) : null,
        questions,
        implementations: impls.rows.map(im => ({
          ...im, status: implementationStatus(im), marks: marks.get(im.id),
        })),
      };
      mySpec.locked = mySpec.implementations.some(im => im.locked_at);
      mySpec.paired = mySpec.implementations.length > 0;
    }

    // Specs I've been assigned to implement.
    const assigned = await pool.query(
      `SELECT im.*, sp.student_id AS author_id, u.name AS author_name,
              cv.version_no AS current_version_no, cv.snapshot AS current_snapshot,
              lv.version_no AS locked_version_no, lv.snapshot AS locked_snapshot
       FROM implementations im
       JOIN specs sp ON sp.id = im.spec_id
       JOIN users u ON u.id = sp.student_id
       LEFT JOIN spec_versions cv ON cv.id = sp.current_version_id
       LEFT JOIN spec_versions lv ON lv.id = im.spec_version_id
       WHERE im.student_id = $1 AND sp.context_type = 'problem' AND sp.context_id = $2
       ORDER BY im.id`,
      [req.user.id, problem.id]
    );
    const questions = await questionsBySpec([...new Set(assigned.rows.map(im => im.spec_id))]);
    const marks = await marksByImplementation(assigned.rows.map(im => im.id));
    const assignments = assigned.rows.map(im => {
      const snapshot = im.locked_snapshot || im.current_snapshot;
      return {
        impl: im,
        status: implementationStatus(im),
        snapshot,
        versionNo: im.locked_version_no || im.current_version_no,
        rendered: renderSpec(snapshot),
        starter: starterCode(snapshot),
        // A partner's edit can leave the spec failing the release check;
        // it can't be locked until they fix it.
        problems: im.locked_at ? [] : releaseCheck(snapshot, problem.min_examples || 1),
        questions: questions.get(im.spec_id),
        marks: marks.get(im.id),
      };
    });

    res.render('open-spec', {
      user: req.user,
      problem,
      mySpec,
      assignments,
      msg: req.query.msg || null,
      renderSpec,
      ...viewHelpers,
    });
  } catch (err) { next(err); }
});

// Save (action=save) or save and release (action=release) my spec.
// Editing is allowed until a partner locks it. Before pairing, any save puts
// a released spec back to drafting until it is released again; after
// pairing it stays released, and a save that breaks the release check only
// blocks the partner's lock.
router.post('/problems/:id/spec', requireAuth, async (req, res, next) => {
  const client = await pool.connect();
  try {
    const problem = await loadProblem(req.params.id);
    if (!problem) return res.status(404).send('Open-spec problem not found');
    const url = `/open-spec/problems/${problem.id}`;

    const snapshot = snapshotFromForm(req.body);
    const problems = releaseCheck(snapshot, problem.min_examples || 1);

    await client.query('BEGIN');
    const specUpsert = await client.query(
      `INSERT INTO specs (problem_id, context_type, context_id, student_id, status)
       VALUES ($1, 'problem', $1, $2, 'drafting')
       ON CONFLICT (problem_id, student_id) DO UPDATE SET updated_at = NOW()
       RETURNING *`,
      [problem.id, req.user.id]
    );
    const spec = specUpsert.rows[0];
    const impls = await client.query('SELECT locked_at FROM implementations WHERE spec_id = $1', [spec.id]);
    if (impls.rows.some(im => im.locked_at)) {
      await client.query('ROLLBACK');
      return redirectWithMsg(res, url, 'Your partner has locked this spec, so it can’t be edited any more.');
    }
    await saveSnapshot(client, spec.id, snapshot);

    const paired = impls.rows.length > 0;
    let status = spec.status;
    let msg;
    if (paired) {
      status = 'released';
      msg = problems.length ? 'Saved — but your partner can’t start implementing until the problems below are fixed.' : 'Saved.';
    } else if (req.body.action === 'release') {
      if (problems.length) {
        status = 'drafting';
        msg = 'Saved as a draft. Fix the problems below to release it.';
      } else {
        status = problem.require_teacher_approval ? 'awaiting_approval' : 'released';
        msg = status === 'released' ? 'Released — it will go to a partner in the next round.' : 'Sent to your teacher for approval.';
      }
    } else {
      status = 'drafting';
      msg = 'Draft saved.';
    }
    await client.query(
      `UPDATE specs SET status = $1,
         teacher_comment = CASE WHEN $1 = 'drafting' THEN teacher_comment ELSE NULL END
       WHERE id = $2`,
      [status, spec.id]
    );
    await client.query('COMMIT');
    redirectWithMsg(res, url, msg);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

// ── Questions ──────────────────────────────────────────────────────────────

router.post('/implementations/:id/questions', requireAuth, async (req, res, next) => {
  try {
    const impl = await loadImplementation(req.params.id);
    if (!impl || impl.student_id !== req.user.id) return res.status(404).send('Assignment not found');
    const url = `/open-spec/problems/${impl.problem_id}`;
    if (impl.locked_at) return redirectWithMsg(res, url, 'The spec is locked, so no more questions.');
    const body = String(req.body.body || '').trim();
    if (!body) return redirectWithMsg(res, url, 'Type a question first.');
    await pool.query(
      'INSERT INTO spec_questions (spec_id, asker_id, body) VALUES ($1, $2, $3)', [impl.spec_id, req.user.id, body]
    );
    redirectWithMsg(res, url, 'Question sent.');
  } catch (err) { next(err); }
});

// The author answers by editing the spec, then marks the question
// spec_updated (only if the spec changed after it was asked) or
// already_in_spec.
router.post('/questions/:id/resolve', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT q.*, sp.student_id AS author_id, sp.context_id AS problem_id, sp.current_version_id,
              EXISTS (SELECT 1 FROM implementations WHERE spec_id = sp.id AND locked_at IS NOT NULL) AS locked,
              EXISTS (SELECT 1 FROM spec_versions WHERE spec_id = sp.id AND created_at > q.created_at) AS edited_since
       FROM spec_questions q JOIN specs sp ON sp.id = q.spec_id WHERE q.id = $1`,
      [req.params.id]
    );
    const q = rows[0];
    if (!q || q.author_id !== req.user.id) return res.status(404).send('Question not found');
    const url = `/open-spec/problems/${q.problem_id}`;
    if (q.locked) return redirectWithMsg(res, url, 'The spec is locked, so questions can’t be answered any more.');

    const resolution = req.body.resolution;
    if (resolution === 'spec_updated' && !q.edited_since) {
      return redirectWithMsg(res, url, 'Edit and save your spec to answer the question first, then mark it “spec updated”.');
    }
    if (resolution !== 'spec_updated' && resolution !== 'already_in_spec') return redirectWithMsg(res, url);
    await pool.query(
      `UPDATE spec_questions SET resolution = $1, answered_version_id = $2, resolved_at = NOW() WHERE id = $3`,
      [resolution, q.current_version_id, q.id]
    );
    redirectWithMsg(res, url, 'Question marked.');
  } catch (err) { next(err); }
});

// ── Lock, implement, submit ────────────────────────────────────────────────

router.post('/implementations/:id/lock', requireAuth, async (req, res, next) => {
  try {
    const impl = await loadImplementation(req.params.id);
    if (!impl || impl.student_id !== req.user.id) return res.status(404).send('Assignment not found');
    const url = `/open-spec/problems/${impl.problem_id}`;
    if (impl.locked_at) return redirectWithMsg(res, url);
    const version = await loadVersion(impl.current_version_id);
    if (!version || releaseCheck(version.snapshot, impl.min_examples || 1).length) {
      return redirectWithMsg(res, url, 'This spec has problems its author needs to fix before you can start.');
    }
    await pool.query(
      `UPDATE implementations SET spec_version_id = $1, locked_at = NOW(),
         code_text = CASE WHEN code_text = '' THEN $2 ELSE code_text END
       WHERE id = $3 AND locked_at IS NULL`,
      [version.id, starterCode(version.snapshot), impl.id]
    );
    redirectWithMsg(res, url, `Spec locked at version ${version.version_no}. Start implementing!`);
  } catch (err) { next(err); }
});

// action=run saves the code and runs the tests; action=submit does the same
// and hands the work to the author, after which it can't change.
router.post('/implementations/:id/code', requireAuth, async (req, res, next) => {
  try {
    const impl = await loadImplementation(req.params.id);
    if (!impl || impl.student_id !== req.user.id) return res.status(404).send('Assignment not found');
    const url = `/open-spec/problems/${impl.problem_id}`;
    if (!impl.locked_at) return redirectWithMsg(res, url, 'Click “Start implementing” first.');
    if (impl.submitted_at) return redirectWithMsg(res, url, 'You’ve already submitted this.');

    const version = await loadVersion(impl.spec_version_id);
    const code = String(req.body.code_text || '');
    const result = await runSpecTests(version.snapshot, code);
    const submit = req.body.action === 'submit';
    await pool.query(
      `UPDATE implementations SET code_text = $1, test_result = $2,
         submitted_at = CASE WHEN $3 THEN NOW() ELSE NULL END
       WHERE id = $4`,
      [code, JSON.stringify(result), submit, impl.id]
    );
    redirectWithMsg(res, url, submit
      ? `Submitted with ${result.passed}/${result.total} examples passing.`
      : `${result.passed}/${result.total} examples pass.`);
  } catch (err) { next(err); }
});

// ── Author check ───────────────────────────────────────────────────────────

router.post('/implementations/:id/check', requireAuth, async (req, res, next) => {
  try {
    const impl = await loadImplementation(req.params.id);
    if (!impl || impl.author_id !== req.user.id) return res.status(404).send('Implementation not found');
    const url = `/open-spec/problems/${impl.problem_id}`;
    if (!impl.submitted_at) return redirectWithMsg(res, url, 'Your partner hasn’t submitted yet.');
    const { marks, errors } = marksFromForm(impl.test_result, req.body);
    if (errors.length) return redirectWithMsg(res, url, errors[0]);
    await saveCheckMarks(impl.id, marks, req.user.id);
    redirectWithMsg(res, url, 'Check saved.');
  } catch (err) { next(err); }
});

// ── Teacher: approval, rounds, grid ────────────────────────────────────────

router.get('/problems/:id/review', requireTeacher, async (req, res, next) => {
  try {
    const problem = await loadProblem(req.params.id);
    if (!problem) return res.status(404).send('Open-spec problem not found');

    // Everyone the problem is assigned to, plus anyone who already has work
    // on it (in case an assignment was later removed).
    const roster = await pool.query(
      `SELECT u.id, u.name, u.email FROM users u
       WHERE (u.role = 'student' AND EXISTS (
                SELECT 1 FROM assignments a WHERE a.problem_id = $1 AND (
                  (a.class_id IS NULL AND a.student_id IS NULL)
                  OR a.student_id = u.id
                  OR EXISTS (SELECT 1 FROM class_members cm WHERE cm.class_id = a.class_id AND cm.student_id = u.id)
                )))
          OR EXISTS (SELECT 1 FROM specs WHERE context_type = 'problem' AND context_id = $1 AND student_id = u.id)
       ORDER BY u.name`,
      [problem.id]
    );
    const specs = await pool.query(
      `SELECT sp.*, v.version_no, v.snapshot FROM specs sp
       LEFT JOIN spec_versions v ON v.id = sp.current_version_id
       WHERE sp.context_type = 'problem' AND sp.context_id = $1`,
      [problem.id]
    );
    const impls = await pool.query(
      `SELECT im.*, pr.round, v.version_no AS locked_version_no
       FROM implementations im
       JOIN specs sp ON sp.id = im.spec_id
       LEFT JOIN pairings pr ON pr.id = im.pairing_id
       LEFT JOIN spec_versions v ON v.id = im.spec_version_id
       WHERE sp.context_type = 'problem' AND sp.context_id = $1
       ORDER BY pr.round, im.id`,
      [problem.id]
    );
    const questions = await questionsBySpec(specs.rows.map(sp => sp.id));
    const marks = await marksByImplementation(impls.rows.map(im => im.id));
    const nameOf = new Map(roster.rows.map(u => [u.id, u.name]));
    const specById = new Map(specs.rows.map(sp => [sp.id, sp]));
    const specByStudent = new Map(specs.rows.map(sp => [sp.student_id, sp]));

    const pairs = impls.rows.map(im => {
      const sp = specById.get(im.spec_id);
      return {
        impl: im,
        status: implementationStatus(im),
        authorName: nameOf.get(sp.student_id) || '?',
        implementerName: nameOf.get(im.student_id) || '?',
        spec: sp,
        rendered: sp.snapshot ? renderSpec(sp.snapshot) : null,
        questions: questions.get(sp.id),
        marks: marks.get(im.id),
      };
    });
    const implementerIds = new Set(impls.rows.map(im => im.student_id));
    const unpaired = roster.rows.filter(u => !implementerIds.has(u.id)).map(u => {
      const sp = specByStudent.get(u.id) || null;
      return { ...u, spec: sp, rendered: sp && sp.snapshot ? renderSpec(sp.snapshot) : null };
    });
    const awaiting = specs.rows.filter(sp => sp.status === 'awaiting_approval')
      .map(sp => ({ ...sp, student_name: nameOf.get(sp.student_id) || '?', rendered: sp.snapshot ? renderSpec(sp.snapshot) : '' }));
    const releasedCount = specs.rows.filter(sp => sp.status === 'released').length;
    const readyCount = unpaired.filter(u => u.spec && u.spec.status === 'released').length;

    res.render('open-spec-review', {
      user: req.user,
      problem,
      awaiting,
      releasedCount,
      readyCount,
      pairs,
      unpaired,
      ...viewHelpers,
    });
  } catch (err) { next(err); }
});

router.post('/problems/:id/review', requireTeacher, async (req, res, next) => {
  try {
    const problem = await loadProblem(req.params.id);
    if (!problem) return res.status(404).send('Open-spec problem not found');
    const specIds = [].concat(req.body.spec_ids || []).map(id => parseInt(id, 10)).filter(Boolean);
    if (specIds.length && (req.body.action === 'approve' || req.body.action === 'reject')) {
      const approve = req.body.action === 'approve';
      await pool.query(
        `UPDATE specs SET status = $1, reviewed_by = $2, reviewed_at = NOW(), teacher_comment = $3
         WHERE id = ANY($4) AND context_type = 'problem' AND context_id = $5 AND status = 'awaiting_approval'`,
        [approve ? 'released' : 'drafting', req.user.id, approve ? null : (req.body.comment || null), specIds, problem.id]
      );
    }
    res.redirect(`/open-spec/problems/${problem.id}/review`);
  } catch (err) { next(err); }
});

// A round creates pairings, then one implementation row per pairing — the
// row is what actually assigns the implementer to the spec.
router.post('/problems/:id/pairings/generate', requireTeacher, async (req, res, next) => {
  try {
    const problem = await loadProblem(req.params.id);
    if (!problem) return res.status(404).send('Open-spec problem not found');
    const released = await pool.query(
      `SELECT id, student_id FROM specs WHERE context_type = 'problem' AND context_id = $1 AND status = 'released'`,
      [problem.id]
    );
    const specOf = new Map(released.rows.map(sp => [sp.student_id, sp.id]));
    const created = await generateRound(problem.id, released.rows.map(sp => sp.student_id));
    for (const pr of created) {
      await pool.query(
        `INSERT INTO implementations (pairing_id, spec_id, student_id) VALUES ($1, $2, $3)`,
        [pr.id, specOf.get(pr.spec_author_id), pr.implementer_id]
      );
    }
    res.redirect(`/open-spec/problems/${problem.id}/review`);
  } catch (err) { next(err); }
});

module.exports = router;
