// Function-call test runner for spec-mode exercises. Unlike routes/api.js's
// runPython (stdin -> stdout text diff, used by standard-mode problems),
// this calls a specific function by name with structured JSON inputs and
// inspects its return value or exception — the semantics spec-mode needs
// for both the auto-check (a spec's claims vs the reference solution) and
// the implementer check (submitted code vs a spec's test cases). Both call
// the same checkTestCase() below, per the brief's "same logic... factor it
// into one shared function used in both places."
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PYTHON = process.platform === 'win32' ? 'python' : 'python3';
const DEFAULT_TIMEOUT_MS = 5000;
const MARKER = '###NEWBORN_SWING_RESULT###';

// A Python dict travels (form -> JSONB -> harness and back) as
// { "__dict__": [[key, value], ...] }, never as a plain JSON object: JSON
// object keys can only be strings (so {3: "a"} would reach Python as
// {"3": "a"}), and both JS objects and Postgres JSONB reorder keys, while
// students' dicts are ordered and their reference solutions rely on that.
// A plain object is still accepted anywhere, for specs saved before this.
const DICT_TAG = '__dict__';

function isTaggedDict(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
    && Object.keys(v).length === 1 && Array.isArray(v[DICT_TAG]);
}

function dictEntries(v) {
  return isTaggedDict(v) ? v[DICT_TAG] : Object.entries(v);
}

function buildHarness(code, functionName) {
  // Runs after the submitted code, so the function is already defined.
  // Printed with a marker prefix so student code that itself prints
  // something during the call doesn't get confused with our result line —
  // we only ever read the LAST marker line.
  return `${code}

import json as _ns_json, sys as _ns_sys

def _ns_decode(o):
    if list(o.keys()) == ['${DICT_TAG}']:
        return {(tuple(k) if isinstance(k, list) else k): v for k, v in o['${DICT_TAG}']}
    return o

def _ns_encode(v):
    if isinstance(v, dict):
        return {'${DICT_TAG}': [[_ns_encode(k), _ns_encode(x)] for k, x in v.items()]}
    if isinstance(v, (list, tuple)):
        return [_ns_encode(x) for x in v]
    return v

_ns_inputs = _ns_json.loads(_ns_sys.stdin.read(), object_hook=_ns_decode)
try:
    if isinstance(_ns_inputs, list):
        _ns_result = _ns_encode(${functionName}(*_ns_inputs))
    else:
        _ns_result = _ns_encode(${functionName}(**_ns_inputs))
    try:
        _ns_json.dumps(_ns_result)
    except TypeError:
        _ns_result = repr(_ns_result)
    print('${MARKER}' + _ns_json.dumps({'raised': False, 'returned': _ns_result}))
except Exception as _ns_e:
    print('${MARKER}' + _ns_json.dumps({'raised': True, 'error': str(_ns_e)}))
`;
}

function runFunctionOnInputs(code, functionName, inputs, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const harness = buildHarness(code, functionName);
    const file = path.join(os.tmpdir(), `ns_spec_${crypto.randomBytes(8).toString('hex')}.py`);
    fs.writeFileSync(file, harness);

    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { fs.unlinkSync(file); } catch {}
      resolve(result);
    };

    const proc = spawn(PYTHON, [file], { cwd: os.tmpdir() });
    let stdout = '', stderr = '';

    const timer = setTimeout(() => {
      proc.kill();
      finish({ crashed: true, error: `Time limit exceeded (${Math.round(timeoutMs / 1000)}s)` });
    }, timeoutMs);

    proc.stdin.write(JSON.stringify(inputs || {}));
    proc.stdin.end();
    proc.stdout.on('data', d => { stdout += d.toString(); });
    proc.stderr.on('data', d => { stderr += d.toString(); });

    proc.on('close', () => {
      const lines = stdout.split('\n').map(l => l.trim()).filter(Boolean);
      const resultLine = [...lines].reverse().find(l => l.startsWith(MARKER));
      if (!resultLine) {
        finish({ crashed: true, error: stderr.trim() || 'The code did not run successfully.' });
        return;
      }
      try {
        const parsed = JSON.parse(resultLine.slice(MARKER.length));
        finish({ crashed: false, raised: parsed.raised, returned: parsed.returned, error: parsed.error });
      } catch {
        finish({ crashed: true, error: 'Could not interpret the program output.' });
      }
    });

    proc.on('error', (err) => {
      finish({ crashed: true, error: err.message });
    });
  });
}

// Tight enough to only absorb genuine floating-point representation noise
// (2.00 - 1.15 is 0.8500000000000001 in IEEE 754, not exactly 0.85) — not a
// business-domain tolerance like "within a penny", which would be far too
// loose for non-currency spec-mode problems and could mask real mistakes.
const FLOAT_EPSILON = 1e-9;

function valuesEqual(a, b) {
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return true;
    return Math.abs(a - b) <= FLOAT_EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => valuesEqual(v, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    // Same as Python's dict ==: same keys and values, order ignored. A
    // plain object (a spec saved before dicts kept their key types) only
    // ever had string keys, so compare against it with keys as strings.
    const legacy = !isTaggedDict(a) || !isTaggedDict(b);
    const keyOf = k => (legacy ? String(k) : k);
    const aEntries = dictEntries(a), bEntries = dictEntries(b);
    return aEntries.length === bEntries.length && aEntries.every(([ak, av]) =>
      bEntries.some(([bk, bv]) => valuesEqual(keyOf(ak), keyOf(bk)) && valuesEqual(av, bv)));
  }
  return a === b;
}

// Python spelling of a stored value, for the docstring and check messages.
// Recurses into lists/dicts so nested booleans and None come out spelled
// the Python way (JSON.stringify alone would leave true/false/null, which
// isn't valid Python) — the docstring this feeds is pasted as real code.
function formatPyLiteral(v) {
  if (v === null || v === undefined) return 'None';
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return '[' + v.map(formatPyLiteral).join(', ') + ']';
  if (typeof v === 'object') {
    return '{' + dictEntries(v).map(([k, val]) => `${formatPyLiteral(k)}: ${formatPyLiteral(val)}`).join(', ') + '}';
  }
  return JSON.stringify(v); // plain string
}

// inputs is either keyword arguments by parameter name (spec mode) or a
// list of positional arguments (open specs).
function formatArgs(inputs) {
  if (Array.isArray(inputs)) return inputs.map(formatPyLiteral).join(', ');
  return Object.entries(inputs || {}).map(([k, v]) => `${k}=${formatPyLiteral(v)}`).join(', ');
}

function formatCall(functionName, inputs) {
  return `${functionName}(${formatArgs(inputs)})`;
}

// Runs `code`'s function on testCase.inputs and checks the result against
// testCase's own expect_type/expected_value. Used both to check a spec's
// claims against the reference solution, and to check an implementation's
// behavior against a spec's test cases.
async function checkTestCase(code, functionName, testCase, timeoutMs) {
  const run = await runFunctionOnInputs(code, functionName, testCase.inputs, timeoutMs);
  const call = formatCall(functionName, testCase.inputs);

  if (run.crashed) {
    return { passed: false, crashed: true, message: `${call} — the code did not run: ${run.error}` };
  }

  if (testCase.expect_type === 'raises') {
    if (run.raised) return { passed: true, actual: { raised: true } };
    return {
      passed: false,
      actual: { raised: false, returned: run.returned },
      message: `${call} was claimed to cause an error, but it returned ${formatPyLiteral(run.returned)} instead.`,
    };
  }

  // expect_type === 'returns'
  if (run.raised) {
    return {
      passed: false,
      actual: { raised: true, error: run.error },
      message: `${call} was claimed to return ${formatPyLiteral(testCase.expected_value)}, but it raised an error instead: ${run.error}`,
    };
  }
  const passed = valuesEqual(run.returned, testCase.expected_value);
  return {
    passed,
    actual: { raised: false, returned: run.returned },
    message: passed ? undefined : `${call} was claimed to return ${formatPyLiteral(testCase.expected_value)}, but it actually returns ${formatPyLiteral(run.returned)}.`,
  };
}

// Runs `code` against every example in an open-spec version snapshot (see
// lib/openSpec.js). Standalone on purpose: it needs only a spec version and
// some code, nothing about problems, pairings or who wrote what.
async function runSpecTests(snapshot, code, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const details = [];
  for (const ex of snapshot.examples || []) {
    const r = await checkTestCase(code, snapshot.function_name, ex, timeoutMs);
    details.push({
      ord: ex.ord, inputs: ex.inputs, expect_type: ex.expect_type, expected_value: ex.expected_value,
      passed: r.passed, message: r.message || null,
    });
  }
  return { passed: details.filter(d => d.passed).length, total: details.length, details };
}

module.exports = {
  runFunctionOnInputs, checkTestCase, runSpecTests, formatCall, formatArgs, formatPyLiteral, isTaggedDict, DICT_TAG, DEFAULT_TIMEOUT_MS,
};
