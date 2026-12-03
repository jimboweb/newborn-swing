// The author's check of a submitted implementation: each failing example,
// plus any general problems, is marked as a spec problem or an
// implementation problem. Kept apart from pairing and the open-spec routes
// because it is an early version of the reviewer role team projects will
// add — the checker could later be a teacher or another student.
const pool = require('../db');

const KINDS = ['spec_problem', 'implementation_problem'];
const KIND_LABELS = { spec_problem: 'spec problem', implementation_problem: 'implementation problem' };

// Reads the check form: kind_<ord>/note_<ord> for every failing example in
// the implementation's test_result, and general_kind/general_note rows for
// problems not tied to an example (a general row with no kind is skipped).
// Returns { marks, errors }.
function marksFromForm(testResult, body) {
  const marks = [];
  const errors = [];
  const failing = ((testResult && testResult.details) || []).filter(d => !d.passed);
  for (const d of failing) {
    const kind = body[`kind_${d.ord}`];
    if (!KINDS.includes(kind)) {
      errors.push(`Mark example ${d.ord + 1} as a spec problem or an implementation problem.`);
      continue;
    }
    marks.push({ example_ord: d.ord, kind, note: String(body[`note_${d.ord}`] ?? '').trim() || null });
  }
  const generalKinds = [].concat(body.general_kind ?? []);
  const generalNotes = [].concat(body.general_note ?? []);
  generalKinds.forEach((kind, i) => {
    const note = String(generalNotes[i] ?? '').trim();
    if (!KINDS.includes(kind)) {
      if (note) errors.push('Each general problem needs a kind: spec problem or implementation problem.');
      return;
    }
    marks.push({ example_ord: null, kind, note: note || null });
  });
  return { marks, errors };
}

// Replaces the implementation's marks and records when it was checked.
async function saveCheckMarks(implementationId, marks, markedBy) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM check_marks WHERE implementation_id = $1', [implementationId]);
    for (const m of marks) {
      await client.query(
        `INSERT INTO check_marks (implementation_id, example_ord, kind, note, marked_by) VALUES ($1, $2, $3, $4, $5)`,
        [implementationId, m.example_ord, m.kind, m.note, markedBy]
      );
    }
    await client.query('UPDATE implementations SET checked_at = NOW() WHERE id = $1', [implementationId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { marksFromForm, saveCheckMarks, KINDS, KIND_LABELS };
