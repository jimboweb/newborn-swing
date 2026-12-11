// Unit tests for lib/team/merge.js and lib/team/diff.js. No database.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeFiles } = require('../lib/team/merge');
const { diffFiles } = require('../lib/team/diff');

const BASE = 'line 1\nline 2\nline 3\nline 4\nline 5\n';
const lines = (...l) => l.join('\n') + '\n';

// Rebuilds a lines-conflict file with each region resolved by pick(region).
function resolve(conflict, pick) {
  return conflict.chunks.map(c => (c.lines ? c.lines : pick(conflict.regions[c.region]))).flat().join('\n');
}

// ── Every row of the merge table (brief section 5) ──

test('unchanged on both sides: keep it', () => {
  const r = mergeFiles({ 'a.html': BASE }, { 'a.html': BASE }, { 'a.html': BASE });
  assert.deepEqual(r, { files: { 'a.html': BASE }, conflicts: [] });
});

test('changed on our side only: take ours', () => {
  const ours = BASE.replace('line 2', 'LINE TWO');
  const r = mergeFiles({ f: BASE }, { f: ours }, { f: BASE });
  assert.deepEqual(r, { files: { f: ours }, conflicts: [] });
});

test('changed on their side only: take theirs', () => {
  const theirs = BASE.replace('line 4', 'LINE FOUR');
  const r = mergeFiles({ f: BASE }, { f: BASE }, { f: theirs });
  assert.deepEqual(r, { files: { f: theirs }, conflicts: [] });
});

test('changed identically on both sides: take it', () => {
  const both = BASE.replace('line 3', 'same edit');
  const r = mergeFiles({ f: BASE }, { f: both }, { f: both });
  assert.deepEqual(r, { files: { f: both }, conflicts: [] });
});

test('changed differently on both sides, overlapping: a lines conflict', () => {
  const r = mergeFiles({ f: BASE }, { f: BASE.replace('line 3', 'ours 3') }, { f: BASE.replace('line 3', 'theirs 3') });
  assert.deepEqual(r.files, {});
  assert.equal(r.conflicts.length, 1);
  const c = r.conflicts[0];
  assert.equal(c.path, 'f');
  assert.equal(c.kind, 'lines');
  assert.equal(c.regions.length, 1);
  assert.deepEqual(c.regions[0].base, ['line 3']);
  assert.deepEqual(c.regions[0].ours, ['ours 3']);
  assert.deepEqual(c.regions[0].theirs, ['theirs 3']);
  assert.deepEqual(c.regions[0].before, ['line 1', 'line 2']);
  assert.deepEqual(c.regions[0].after, ['line 4', 'line 5', '']);
  assert.equal(resolve(c, reg => reg.ours), BASE.replace('line 3', 'ours 3'));
  assert.ok(!JSON.stringify(r).includes('<<<<<<<'), 'no conflict markers anywhere');
});

test('added on our side only: add it', () => {
  const r = mergeFiles({}, { 'new.css': 'p {}\n' }, {});
  assert.deepEqual(r, { files: { 'new.css': 'p {}\n' }, conflicts: [] });
});

test('added on their side only: add it', () => {
  const r = mergeFiles({}, {}, { 'new.css': 'p {}\n' });
  assert.deepEqual(r, { files: { 'new.css': 'p {}\n' }, conflicts: [] });
});

test('added on both sides, same content: add it', () => {
  const r = mergeFiles({}, { 'new.css': 'p {}\n' }, { 'new.css': 'p {}\n' });
  assert.deepEqual(r, { files: { 'new.css': 'p {}\n' }, conflicts: [] });
});

test('added on both sides, different content: a file conflict', () => {
  const r = mergeFiles({}, { 'new.css': 'p { color: red; }\n' }, { 'new.css': 'p { color: blue; }\n' });
  assert.deepEqual(r.files, {});
  assert.deepEqual(r.conflicts, [{
    path: 'new.css', kind: 'file', reason: 'added-differently',
    base: null, ours: 'p { color: red; }\n', theirs: 'p { color: blue; }\n',
  }]);
});

test('deleted on our side, unchanged on theirs: delete it', () => {
  const r = mergeFiles({ old: BASE, keep: 'x' }, { keep: 'x' }, { old: BASE, keep: 'x' });
  assert.deepEqual(r, { files: { keep: 'x' }, conflicts: [] });
});

test('deleted on their side, unchanged on ours: delete it', () => {
  const r = mergeFiles({ old: BASE }, { old: BASE }, {});
  assert.deepEqual(r, { files: {}, conflicts: [] });
});

test('deleted on both sides: delete it', () => {
  const r = mergeFiles({ old: BASE }, {}, {});
  assert.deepEqual(r, { files: {}, conflicts: [] });
});

test('deleted on our side, changed on theirs: a file conflict', () => {
  const theirs = BASE.replace('line 1', 'edited');
  const r = mergeFiles({ f: BASE }, {}, { f: theirs });
  assert.deepEqual(r.files, {});
  assert.deepEqual(r.conflicts, [{ path: 'f', kind: 'file', reason: 'deleted-ours-changed-theirs', base: BASE, ours: null, theirs }]);
});

test('deleted on their side, changed on ours: a file conflict', () => {
  const ours = BASE.replace('line 1', 'edited');
  const r = mergeFiles({ f: BASE }, { f: ours }, {});
  assert.deepEqual(r.conflicts, [{ path: 'f', kind: 'file', reason: 'deleted-theirs-changed-ours', base: BASE, ours, theirs: null }]);
});

// ── Extra cases ──

test('two non-overlapping edits to the same file merge cleanly', () => {
  const ours = BASE.replace('line 1', 'ours 1');
  const theirs = BASE.replace('line 5', 'theirs 5');
  const r = mergeFiles({ f: BASE }, { f: ours }, { f: theirs });
  assert.deepEqual(r, { files: { f: lines('ours 1', 'line 2', 'line 3', 'line 4', 'theirs 5') }, conflicts: [] });
});

test('two different edits to the same line conflict', () => {
  const r = mergeFiles({ f: BASE }, { f: BASE.replace('line 2', 'A') }, { f: BASE.replace('line 2', 'B') });
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.conflicts[0].kind, 'lines');
});

test('where the boundary is: edits with one unchanged line between them merge', () => {
  // ours edits line 2, theirs edits line 4; line 3 separates them.
  const r = mergeFiles({ f: BASE }, { f: BASE.replace('line 2', 'ours 2') }, { f: BASE.replace('line 4', 'theirs 4') });
  assert.deepEqual(r, { files: { f: lines('line 1', 'ours 2', 'line 3', 'theirs 4', 'line 5') }, conflicts: [] });
});

test('where the boundary is: edits on directly adjacent lines conflict (as in Git)', () => {
  // ours edits line 2, theirs edits line 3: touching, not overlapping.
  const r = mergeFiles({ f: BASE }, { f: BASE.replace('line 2', 'ours 2') }, { f: BASE.replace('line 3', 'theirs 3') });
  assert.equal(r.conflicts.length, 1);
  const reg = r.conflicts[0].regions[0];
  // The region covers both lines on every side.
  assert.deepEqual(reg.base, ['line 2', 'line 3']);
  assert.deepEqual(reg.ours, ['ours 2', 'line 3']);
  assert.deepEqual(reg.theirs, ['line 2', 'theirs 3']);
});

test('where the boundary is: insertions at the same spot conflict', () => {
  const r = mergeFiles({ f: BASE }, { f: BASE.replace('line 3\n', 'line 3\nours new\n') }, { f: BASE.replace('line 3\n', 'line 3\ntheirs new\n') });
  assert.equal(r.conflicts.length, 1);
  assert.deepEqual(r.conflicts[0].regions[0].base, []);
});

test('Windows and Unix line endings in the same merge', () => {
  const winBase = BASE.replace(/\n/g, '\r\n');
  // Ours: same text as base but with Windows endings and one real edit.
  const ours = winBase.replace('line 1', 'ours 1');
  const theirs = BASE.replace('line 5', 'theirs 5');
  const r = mergeFiles({ f: winBase }, { f: ours }, { f: theirs });
  assert.deepEqual(r, { files: { f: lines('ours 1', 'line 2', 'line 3', 'line 4', 'theirs 5') }, conflicts: [] });
  // Only line endings differ: not a change at all.
  const r2 = mergeFiles({ f: BASE }, { f: winBase }, { f: BASE });
  assert.deepEqual(r2, { files: { f: BASE }, conflicts: [] });
});

test('a file with no trailing newline', () => {
  const base = 'a\nb\nc';
  const r = mergeFiles({ f: base }, { f: 'A\nb\nc' }, { f: 'a\nb\nC' });
  assert.deepEqual(r, { files: { f: 'A\nb\nC' }, conflicts: [] });
  // Adding a final newline on one side while the other edits line 1.
  const r2 = mergeFiles({ f: base }, { f: 'a\nb\nc\n' }, { f: 'X\nb\nc' });
  assert.deepEqual(r2, { files: { f: 'X\nb\nc\n' }, conflicts: [] });
});

test('an empty file', () => {
  // Empty on all sides.
  assert.deepEqual(mergeFiles({ f: '' }, { f: '' }, { f: '' }), { files: { f: '' }, conflicts: [] });
  // Empty base, one side fills it.
  assert.deepEqual(mergeFiles({ f: '' }, { f: 'hello\n' }, { f: '' }), { files: { f: 'hello\n' }, conflicts: [] });
  // Empty base, both fill it differently: a lines conflict.
  const r = mergeFiles({ f: '' }, { f: 'ours\n' }, { f: 'theirs\n' });
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.conflicts[0].kind, 'lines');
  // An added empty file is still a file.
  assert.deepEqual(mergeFiles({}, { 'empty.js': '' }, {}), { files: { 'empty.js': '' }, conflicts: [] });
});

test('several paths at once: clean ones merge, conflicted ones are left out of files', () => {
  const r = mergeFiles(
    { 'index.html': BASE, 'style.css': 'a\n', 'script.js': 'x\n' },
    { 'index.html': BASE.replace('line 1', 'o'), 'style.css': 'ours\n', 'script.js': 'x\n' },
    { 'index.html': BASE.replace('line 5', 't'), 'style.css': 'theirs\n', 'script.js': 'x\n', 'new.js': 'n\n' }
  );
  assert.deepEqual(Object.keys(r.files).sort(), ['index.html', 'new.js', 'script.js']);
  assert.deepEqual(r.conflicts.map(c => c.path), ['style.css']);
});

// ── diffFiles ──

test('diffFiles reports added, removed, changed and unchanged, with side-by-side rows', () => {
  const d = diffFiles(
    { 'same.css': 'a\n', 'gone.js': 'x\ny\n', 'page.html': 'one\ntwo\nthree\n' },
    { 'same.css': 'a\r\n', 'new.js': 'n\n', 'page.html': 'one\nTWO\nthree\nfour\n' }
  );
  assert.deepEqual(d.map(f => [f.path, f.status]), [
    ['gone.js', 'removed'], ['new.js', 'added'], ['page.html', 'changed'], ['same.css', 'unchanged'],
  ]);
  const page = d.find(f => f.path === 'page.html');
  assert.deepEqual(page.rows, [
    { type: 'same', left: 'one', right: 'one', leftNo: 1, rightNo: 1 },
    { type: 'changed', left: 'two', right: 'TWO', leftNo: 2, rightNo: 2 },
    { type: 'same', left: 'three', right: 'three', leftNo: 3, rightNo: 3 },
    { type: 'added', left: null, right: 'four', leftNo: null, rightNo: 4 },
  ]);
  assert.deepEqual(d.find(f => f.path === 'gone.js').rows.map(r => r.type), ['removed', 'removed']);
});
