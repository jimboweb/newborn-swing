// diffFiles(oldFiles, newFiles): per-path status, and for changed files a
// line-by-line diff laid out for a side-by-side view (milestone 5's review
// screen). Pure; never touches the database.
const { diffComm } = require('node-diff3');
const { normalizeContent, has } = require('./files');

// Lines as shown to a person: a final newline doesn't make an extra empty line.
function displayLines(content) {
  const text = normalizeContent(content);
  if (text === '') return [];
  return text.replace(/\n$/, '').split('\n');
}

// Rows for a side-by-side view. Each row is
//   { type: 'same' | 'changed' | 'removed' | 'added',
//     left: text | null, right: text | null, leftNo: n | null, rightNo: n | null }
// leftNo/rightNo are 1-based line numbers in the old and new file.
function lineRows(oldText, newText) {
  const rows = [];
  let l = 0, r = 0;
  for (const chunk of diffComm(displayLines(oldText), displayLines(newText))) {
    if (chunk.common) {
      for (const line of chunk.common) rows.push({ type: 'same', left: line, right: line, leftNo: ++l, rightNo: ++r });
      continue;
    }
    const gone = chunk.buffer1 || [];
    const came = chunk.buffer2 || [];
    const n = Math.max(gone.length, came.length);
    for (let i = 0; i < n; i++) {
      const hasLeft = i < gone.length, hasRight = i < came.length;
      rows.push({
        type: hasLeft && hasRight ? 'changed' : hasLeft ? 'removed' : 'added',
        left: hasLeft ? gone[i] : null,
        right: hasRight ? came[i] : null,
        leftNo: hasLeft ? ++l : null,
        rightNo: hasRight ? ++r : null,
      });
    }
  }
  return rows;
}

// Returns [{ path, status: 'added'|'removed'|'changed'|'unchanged', rows }],
// sorted by path. rows is present for every status except 'unchanged'.
function diffFiles(oldFiles = {}, newFiles = {}) {
  const paths = [...new Set([...Object.keys(oldFiles), ...Object.keys(newFiles)])].sort();
  return paths.map(path => {
    const inOld = has(oldFiles, path), inNew = has(newFiles, path);
    if (!inOld) return { path, status: 'added', rows: lineRows('', newFiles[path]) };
    if (!inNew) return { path, status: 'removed', rows: lineRows(oldFiles[path], '') };
    const a = normalizeContent(oldFiles[path]), b = normalizeContent(newFiles[path]);
    if (a === b) return { path, status: 'unchanged' };
    return { path, status: 'changed', rows: lineRows(a, b) };
  });
}

module.exports = { diffFiles, displayLines };
