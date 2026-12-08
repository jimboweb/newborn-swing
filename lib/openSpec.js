// The open-spec model: a student-written function spec (name, typed
// parameters, return type, purpose, raises conditions, structured examples)
// with no reference function behind it. Nothing here knows about pairings
// or assignment flow, so team projects can reuse it as-is.
//
// A spec's content travels as a "snapshot" — the same shape stored in
// spec_versions.snapshot and handed to runSpecTests():
//   { function_name, params: [{name, type}], return_type, purpose,
//     raises: [condition], examples: [{ord, inputs: [arg...], expect_type,
//     expected_value}] }
// Example inputs are positional (one stored value per parameter, in order),
// so renaming a parameter never strands an example's arguments.
const { coerceValue } = require('./specValues');
const { formatPyLiteral } = require('./specRunner');

const PY_KEYWORDS = new Set(('False None True and as assert async await break class continue def del elif else '
  + 'except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield').split(' '));

function isIdentifier(s) {
  return /^[A-Za-z_]\w*$/.test(s) && !PY_KEYWORDS.has(s);
}

// Builds a snapshot from the spec form (views/open-spec.ejs). Example
// argument j of every row is posted as arg_<j>, so the server lines rows up
// by position; case_row is one hidden field per example row, so a function
// with no parameters still has a row count.
function snapshotFromForm(body) {
  const names = [].concat(body.param_name ?? []);
  const types = [].concat(body.param_type ?? []);
  const params = names.map((n, i) => ({ name: String(n).trim(), type: String(types[i] ?? '').trim() }));
  const rowCount = [].concat(body.case_row ?? []).length;
  const expectedValues = [].concat(body.expected_value ?? []);
  const argArrays = params.map((_, j) => [].concat(body[`arg_${j}`] ?? []));
  const examples = [];
  for (let i = 0; i < rowCount; i++) {
    const expectType = body[`expect_type_${i}`] === 'raises' ? 'raises' : 'returns';
    examples.push({
      ord: i,
      inputs: argArrays.map(arr => coerceValue(arr[i])),
      expect_type: expectType,
      expected_value: expectType === 'returns' ? coerceValue(expectedValues[i]) : null,
    });
  }
  return {
    function_name: String(body.function_name ?? '').trim(),
    params,
    return_type: String(body.return_type ?? '').trim(),
    purpose: normalizePurpose(body.purpose),
    raises: String(body.raises ?? '').split('\n').map(s => s.trim()).filter(Boolean),
    examples,
  };
}

// The purpose can be a few lines or short paragraphs. Keeps line breaks,
// trims each line, allows at most one blank line in a row, and caps the
// length so a pasted essay can't swamp the docstring.
const PURPOSE_MAX = 1000;
function normalizePurpose(raw) {
  return String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, PURPOSE_MAX)
    .trim();
}

// Typos only: a spec that passes can still be vague or have wrong expected
// values — finding that out is the partner's job. Returns a list of
// problems; empty means the spec can go to a partner. Examples can't name
// a different function (the form builds every call from function_name), so
// the argument count is the call check that matters.
function releaseCheck(snapshot, minExamples = 1) {
  const problems = [];
  if (!snapshot.function_name) problems.push('Give the function a name.');
  else if (!isIdentifier(snapshot.function_name)) problems.push(`"${snapshot.function_name}" isn't a valid Python function name.`);

  const seen = new Set();
  snapshot.params.forEach((p, i) => {
    const label = p.name ? `Parameter "${p.name}"` : `Parameter ${i + 1}`;
    if (!p.name) problems.push(`${label} needs a name.`);
    else if (!isIdentifier(p.name)) problems.push(`"${p.name}" isn't a valid Python parameter name.`);
    else if (seen.has(p.name)) problems.push(`Two parameters are both named "${p.name}".`);
    seen.add(p.name);
    if (!p.type) problems.push(`${label} needs a type.`);
  });

  if (!snapshot.return_type) problems.push('Give a return type.');
  if (!snapshot.purpose) problems.push('Describe what the function does (purpose).');

  if (snapshot.examples.length < minExamples) {
    problems.push(`Write at least ${minExamples} example${minExamples === 1 ? '' : 's'}.`);
  }
  snapshot.examples.forEach((ex, i) => {
    if (!Array.isArray(ex.inputs) || ex.inputs.length !== snapshot.params.length) {
      problems.push(`Example ${i + 1} gives ${Array.isArray(ex.inputs) ? ex.inputs.length : 0} argument(s), but ${snapshot.function_name || 'the function'} takes ${snapshot.params.length}.`);
    }
  });
  return problems;
}

function signature(snapshot) {
  const params = snapshot.params.map(p => (p.type ? `${p.name}: ${p.type}` : p.name)).join(', ');
  const ret = snapshot.return_type ? ` -> ${snapshot.return_type}` : '';
  return `def ${snapshot.function_name || '???'}(${params})${ret}:`;
}

// The spec as the implementer reads it: a def line with type hints and a
// docstring. Generated from structured data, never hand-typed. 'raises'
// examples get a plain readable line rather than a fake traceback, the same
// as spec mode's docstring.
function renderSpec(snapshot) {
  const lines = [signature(snapshot), '    """'];
  if (snapshot.purpose) {
    for (const line of snapshot.purpose.split('\n')) lines.push(line ? `    ${line}` : '');
  }
  if (snapshot.raises.length) {
    lines.push('', '    Raises:');
    for (const r of snapshot.raises) lines.push(`        Exception: ${r}`);
  }
  if (snapshot.examples.length) {
    lines.push('');
    for (const ex of snapshot.examples) {
      lines.push(`    >>> ${snapshot.function_name}(${(ex.inputs || []).map(formatPyLiteral).join(', ')})`);
      lines.push(ex.expect_type === 'raises' ? '    Raises an error' : `    ${formatPyLiteral(ex.expected_value)}`);
    }
  }
  lines.push('    """');
  return lines.join('\n');
}

// Starting code for the implementer's editor: the rendered spec with a body
// to replace.
function starterCode(snapshot) {
  return `${renderSpec(snapshot)}\n    pass\n`;
}

// The snapshot of a spec row's current content plus its examples
// (spec_test_cases rows).
function snapshotFromRows(spec, testCases) {
  return {
    function_name: spec.function_name || '',
    params: spec.params || [],
    return_type: spec.return_type || '',
    purpose: spec.purpose || '',
    raises: spec.raises || [],
    examples: testCases.map(tc => ({
      ord: tc.ord, inputs: tc.inputs, expect_type: tc.expect_type, expected_value: tc.expected_value,
    })),
  };
}

// Writes a snapshot as the spec's current content (spec row fields plus
// spec_test_cases) and records a new version if anything changed. `db` is a
// pool client inside the caller's transaction. Returns the current version row.
async function saveSnapshot(db, specId, snapshot) {
  await db.query(
    `UPDATE specs SET function_name = $1, params = $2, return_type = $3, purpose = $4, raises = $5, updated_at = NOW()
     WHERE id = $6`,
    [snapshot.function_name, JSON.stringify(snapshot.params), snapshot.return_type, snapshot.purpose,
     JSON.stringify(snapshot.raises), specId]
  );
  await db.query('DELETE FROM spec_test_cases WHERE spec_id = $1', [specId]);
  for (const ex of snapshot.examples) {
    await db.query(
      `INSERT INTO spec_test_cases (spec_id, ord, inputs, expect_type, expected_value) VALUES ($1, $2, $3, $4, $5)`,
      [specId, ex.ord, JSON.stringify(ex.inputs), ex.expect_type, JSON.stringify(ex.expected_value)]
    );
  }

  // jsonb equality ignores key order, so an unchanged resave adds no version.
  const current = await db.query(
    `SELECT v.*, v.snapshot = $2::jsonb AS same FROM specs s JOIN spec_versions v ON v.id = s.current_version_id
     WHERE s.id = $1`,
    [specId, JSON.stringify(snapshot)]
  );
  if (current.rows.length && current.rows[0].same) return current.rows[0];

  const inserted = await db.query(
    `INSERT INTO spec_versions (spec_id, version_no, snapshot)
     SELECT $1, COALESCE(MAX(version_no), 0) + 1, $2 FROM spec_versions WHERE spec_id = $1
     RETURNING *`,
    [specId, JSON.stringify(snapshot)]
  );
  await db.query('UPDATE specs SET current_version_id = $1 WHERE id = $2', [inserted.rows[0].id, specId]);
  return inserted.rows[0];
}

// Where one implementation is in the flow, for the student and teacher views.
function implementationStatus(impl) {
  if (impl.checked_at) return 'checked';
  if (impl.submitted_at) return 'submitted';
  if (impl.locked_at) return impl.test_result ? 'implementing' : 'locked';
  return 'in_questions';
}

const STATUS_LABELS = {
  drafting: 'drafting',
  awaiting_approval: 'awaiting approval',
  released: 'released',
  in_questions: 'in questions',
  locked: 'locked',
  implementing: 'implementing',
  submitted: 'submitted',
  checked: 'checked',
};

module.exports = {
  snapshotFromForm, snapshotFromRows, releaseCheck, renderSpec, starterCode, saveSnapshot,
  implementationStatus, STATUS_LABELS,
};
