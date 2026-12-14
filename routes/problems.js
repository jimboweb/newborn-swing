const express = require('express');
const router = express.Router();
const pool = require('../db');
const { requireAuth, requireTeacher } = require('../middleware/auth');

router.get('/new', requireTeacher, (req, res) => {
  res.render('problem-form', { user: req.user, problem: null, testCases: [] });
});

// 'open_spec' problems have only a prompt: no reference solution, function
// name or parameters — each student's spec declares its own.
function parseSpecFields(body) {
  const mode = ['spec', 'open_spec'].includes(body.mode) ? body.mode : 'standard';
  const anySpec = mode !== 'standard';
  const minExamples = body.min_examples && body.min_examples.trim() !== '' ? parseInt(body.min_examples, 10) : null;
  const paramNames = (body.param_names || '').split(',').map(s => s.trim()).filter(Boolean);
  return {
    mode,
    reference_solution: mode === 'spec' ? (body.reference_solution || '') : null,
    min_examples: anySpec ? minExamples : null,
    require_teacher_approval: anySpec && body.require_teacher_approval === 'on',
    function_name: mode === 'spec' ? (body.function_name || '').trim() : null,
    param_names: mode === 'spec' ? paramNames : [],
  };
}

router.post('/', requireTeacher, async (req, res, next) => {
  const { title, description, starter_code, default_stdin, time_limit_seconds, inputs, expected_outputs, is_hidden } = req.body;
  const timeLimit = Math.max(1, Math.min(60, parseInt(time_limit_seconds, 10) || 5));
  const spec = parseSpecFields(req.body);
  try {
    const result = await pool.query(
      `INSERT INTO problems
         (title, description, starter_code, default_stdin, time_limit_seconds, created_by,
          mode, reference_solution, min_examples, require_teacher_approval, function_name, param_names)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
      [title, description, starter_code || '', default_stdin || '', timeLimit, req.user.id,
       spec.mode, spec.reference_solution, spec.min_examples, spec.require_teacher_approval, spec.function_name, spec.param_names]
    );
    const problemId = result.rows[0].id;

    if (spec.mode === 'standard') {
      const inputs_ = [].concat(inputs || []);
      const outputs_ = [].concat(expected_outputs || []);
      const hidden_ = [].concat(is_hidden || []);

      for (let i = 0; i < inputs_.length; i++) {
        if (outputs_[i] === undefined) continue;
        await pool.query(
          'INSERT INTO test_cases (problem_id, input, expected_output, is_hidden) VALUES ($1, $2, $3, $4)',
          [problemId, inputs_[i], outputs_[i], hidden_[i] === 'on']
        );
      }
    }

    res.redirect('/dashboard');
  } catch (err) {
    next(err);
  }
});

router.get('/:id/assignments', requireTeacher, async (req, res, next) => {
  try {
    const problem = await pool.query('SELECT * FROM problems WHERE id = $1', [req.params.id]);
    if (!problem.rows.length) return res.status(404).send('Problem not found');

    const assignments = await pool.query(
      `SELECT a.id, a.class_id, a.student_id, a.assigned_at,
              c.name AS class_name, u.name AS student_name, u.email AS student_email
       FROM assignments a
       LEFT JOIN classes c ON c.id = a.class_id
       LEFT JOIN users u ON u.id = a.student_id
       WHERE a.problem_id = $1
       ORDER BY a.assigned_at`,
      [req.params.id]
    );
    const classes = await pool.query('SELECT * FROM classes WHERE created_by = $1 ORDER BY name', [req.user.id]);
    const students = await pool.query("SELECT id, name, email FROM users WHERE role = 'student' ORDER BY name");

    res.render('problem-assignments', {
      user: req.user,
      problem: problem.rows[0],
      assignments: assignments.rows,
      classes: classes.rows,
      students: students.rows,
    });
  } catch (err) { next(err); }
});

router.post('/:id/assignments', requireTeacher, async (req, res, next) => {
  const { type, class_id, student_id } = req.body;
  try {
    if (type === 'global') {
      await pool.query(
        `INSERT INTO assignments (problem_id, assigned_by)
         SELECT $1, $2 WHERE NOT EXISTS (
           SELECT 1 FROM assignments WHERE problem_id = $1 AND class_id IS NULL AND student_id IS NULL
         )`,
        [req.params.id, req.user.id]
      );
    } else if (type === 'class' && class_id) {
      await pool.query(
        `INSERT INTO assignments (problem_id, assigned_by, class_id)
         SELECT $1, $2, $3 WHERE NOT EXISTS (
           SELECT 1 FROM assignments WHERE problem_id = $1 AND class_id = $3
         )`,
        [req.params.id, req.user.id, class_id]
      );
    } else if (type === 'student' && student_id) {
      await pool.query(
        `INSERT INTO assignments (problem_id, assigned_by, student_id)
         SELECT $1, $2, $3 WHERE NOT EXISTS (
           SELECT 1 FROM assignments WHERE problem_id = $1 AND student_id = $3
         )`,
        [req.params.id, req.user.id, student_id]
      );
    }
    res.redirect(`/problems/${req.params.id}/assignments`);
  } catch (err) { next(err); }
});

router.post('/:id/assignments/:assignmentId/delete', requireTeacher, async (req, res, next) => {
  try {
    await pool.query('DELETE FROM assignments WHERE id = $1', [req.params.assignmentId]);
    res.redirect(`/problems/${req.params.id}/assignments`);
  } catch (err) { next(err); }
});

router.post('/:id/delete', requireTeacher, async (req, res, next) => {
  try {
    await pool.query('DELETE FROM problems WHERE id = $1 AND created_by = $2', [req.params.id, req.user.id]);
    res.redirect('/dashboard');
  } catch (err) {
    next(err);
  }
});

router.get('/:id/edit', requireTeacher, async (req, res, next) => {
  try {
    const problem = await pool.query('SELECT * FROM problems WHERE id = $1 AND created_by = $2', [req.params.id, req.user.id]);
    if (!problem.rows.length) return res.status(404).send('Problem not found');
    const testCases = await pool.query('SELECT * FROM test_cases WHERE problem_id = $1 ORDER BY id', [req.params.id]);
    res.render('problem-form', { user: req.user, problem: problem.rows[0], testCases: testCases.rows });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/edit', requireTeacher, async (req, res, next) => {
  const { title, description, starter_code, default_stdin, time_limit_seconds, inputs, expected_outputs, is_hidden } = req.body;
  const timeLimit = Math.max(1, Math.min(60, parseInt(time_limit_seconds, 10) || 5));
  const spec = parseSpecFields(req.body);
  try {
    await pool.query(
      `UPDATE problems SET
         title = $1, description = $2, starter_code = $3, default_stdin = $4, time_limit_seconds = $5,
         mode = $6, reference_solution = $7, min_examples = $8, require_teacher_approval = $9,
         function_name = $10, param_names = $11
       WHERE id = $12 AND created_by = $13`,
      [title, description, starter_code || '', default_stdin || '', timeLimit,
       spec.mode, spec.reference_solution, spec.min_examples, spec.require_teacher_approval, spec.function_name, spec.param_names,
       req.params.id, req.user.id]
    );

    if (spec.mode === 'standard') {
      await pool.query('DELETE FROM test_cases WHERE problem_id = $1', [req.params.id]);

      const inputs_ = [].concat(inputs || []);
      const outputs_ = [].concat(expected_outputs || []);
      const hidden_ = [].concat(is_hidden || []);

      for (let i = 0; i < inputs_.length; i++) {
        if (outputs_[i] === undefined) continue;
        await pool.query(
          'INSERT INTO test_cases (problem_id, input, expected_output, is_hidden) VALUES ($1, $2, $3, $4)',
          [req.params.id, inputs_[i], outputs_[i], hidden_[i] === 'on']
        );
      }
    }

    res.redirect('/dashboard');
  } catch (err) {
    next(err);
  }
});

router.get('/:id/submissions', requireTeacher, async (req, res, next) => {
  try {
    const problemResult = await pool.query('SELECT * FROM problems WHERE id = $1', [req.params.id]);
    if (!problemResult.rows.length) return res.status(404).send('Problem not found');

    const submissions = await pool.query(
      `SELECT DISTINCT ON (s.student_id)
              s.id, u.name, u.email, s.passed_count, s.total_count, s.created_at, s.code
       FROM submissions s
       JOIN users u ON u.id = s.student_id
       WHERE s.problem_id = $1
       ORDER BY s.student_id, s.created_at DESC`,
      [req.params.id]
    );

    res.render('submissions', {
      user: req.user,
      problem: problemResult.rows[0],
      submissions: submissions.rows,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/history', requireAuth, async (req, res, next) => {
  try {
    const problemResult = await pool.query('SELECT * FROM problems WHERE id = $1', [req.params.id]);
    if (!problemResult.rows.length) return res.status(404).send('Problem not found');

    const submissions = await pool.query(
      `SELECT id, passed_count, total_count, created_at
       FROM submissions
       WHERE problem_id = $1 AND student_id = $2
       ORDER BY created_at DESC`,
      [req.params.id, req.user.id]
    );

    res.render('submission-history', {
      user: req.user,
      problem: problemResult.rows[0],
      submissions: submissions.rows,
    });
  } catch (err) { next(err); }
});

router.get('/:id/submissions/:submissionId', requireAuth, async (req, res, next) => {
  try {
    const problemResult = await pool.query('SELECT * FROM problems WHERE id = $1', [req.params.id]);
    if (!problemResult.rows.length) return res.status(404).send('Problem not found');

    const subResult = await pool.query(
      `SELECT s.id, s.code, s.passed_count, s.total_count, s.created_at, s.student_id,
              u.name, u.email
       FROM submissions s
       JOIN users u ON u.id = s.student_id
       WHERE s.id = $1 AND s.problem_id = $2`,
      [req.params.submissionId, req.params.id]
    );
    if (!subResult.rows.length) return res.status(404).send('Submission not found');

    const sub = subResult.rows[0];
    if (req.user.role !== 'teacher' && req.user.id !== sub.student_id) {
      return res.status(403).send('Forbidden');
    }

    res.render('submission-detail', {
      user: req.user,
      problem: problemResult.rows[0],
      submission: sub,
    });
  } catch (err) { next(err); }
});

// Where this problem sits in a sequence assigned to the student, for the
// IDE's "Next problem" button. A problem can be in more than one sequence:
// ?seq=<id> (set by the dashboard tile and the Next button) picks which one,
// else the lowest-numbered assigned sequence that contains it.
// Returns null when the problem is in no assigned sequence.
async function findSequenceNav(studentId, problemId, seqParam) {
  const wanted = parseInt(seqParam, 10) || null;
  const seqResult = await pool.query(
    `SELECT DISTINCT sq.id
     FROM sequences sq
     JOIN sequence_assignments sa ON sa.sequence_id = sq.id
     JOIN sequence_problems sp ON sp.sequence_id = sq.id AND sp.problem_id = $2
     WHERE (sa.class_id IS NULL AND sa.student_id IS NULL)
        OR sa.student_id = $1
        OR EXISTS (SELECT 1 FROM class_members cm WHERE cm.class_id = sa.class_id AND cm.student_id = $1)
     ORDER BY sq.id`,
    [studentId, problemId]
  );
  if (!seqResult.rows.length) return null;
  const seqId = seqResult.rows.some(r => r.id === wanted) ? wanted : seqResult.rows[0].id;

  const probs = await pool.query(
    `SELECT sp.problem_id, sp.position, s.passed_count, s.total_count
     FROM sequence_problems sp
     LEFT JOIN LATERAL (
       SELECT passed_count, total_count FROM submissions
       WHERE problem_id = sp.problem_id AND student_id = $2
       ORDER BY created_at DESC LIMIT 1
     ) s ON true
     WHERE sp.sequence_id = $1
     ORDER BY sp.position`,
    [seqId, studentId]
  );
  const idx = probs.rows.findIndex(r => r.problem_id === problemId);
  const cur = probs.rows[idx];
  const next = probs.rows[idx + 1];
  return {
    sequenceId: seqId,
    position: idx + 1,
    count: probs.rows.length,
    // Same rule as the dashboard: the latest submission passed every test.
    passed: cur.total_count > 0 && cur.passed_count === cur.total_count,
    nextUrl: next ? `/problems/${next.problem_id}?seq=${seqId}` : null,
  };
}

router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM problems WHERE id = $1', [req.params.id]);
    if (!result.rows.length) return res.status(404).send('Problem not found');
    if (result.rows[0].mode === 'spec') return res.redirect(`/spec/problems/${req.params.id}`);
    if (result.rows[0].mode === 'open_spec') return res.redirect(`/open-spec/problems/${req.params.id}`);
    const sequenceNav = req.user.role === 'student'
      ? await findSequenceNav(req.user.id, result.rows[0].id, req.query.seq)
      : null;
    res.render('ide', { user: req.user, problem: result.rows[0], sequenceNav });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
