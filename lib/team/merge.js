// mergeFiles(base, ours, theirs): a line-based three-way merge of three
// { path: content } maps (briefs/newborn-swing-brief-milestone-3-team-core.md,
// section 5). Pure; never touches the database.
//
// Returns { files, conflicts }:
//   files      the merged { path: content } for every path that merged
//              cleanly. A conflicted path is NOT in files (and nothing ever
//              contains <<<<<<< markers); the caller resolves it.
//   conflicts  one entry per conflicted path, sorted by path:
//     { path, kind: 'file', reason, base, ours, theirs }
//         reason: 'added-differently' | 'deleted-ours-changed-theirs'
//                 | 'deleted-theirs-changed-ours'; a missing side is null.
//     { path, kind: 'lines', regions, chunks }
//         regions: [{ base, ours, theirs, before, after }] (arrays of lines;
//                  before/after are up to CONTEXT lines around the region)
//         chunks:  the whole file in order, as { lines } for merged text and
//                  { region: i } for regions[i]. Join resolved regions with
//                  the lines chunks, using '\n', to rebuild the file.
//
// Lines are split on '\n' (after normalizing line endings), so a final
// newline is an empty last element and a missing final newline merges like
// any other change to the last line.
const { diff3Merge } = require('node-diff3');
const { normalizeContent, has } = require('./files');

const CONTEXT = 3;

function mergeLines(base, ours, theirs) {
  const result = diff3Merge(ours.split('\n'), base.split('\n'), theirs.split('\n'));
  const chunks = [];
  const regions = [];
  for (const part of result) {
    if (part.ok) {
      const last = chunks[chunks.length - 1];
      if (last && last.lines) last.lines.push(...part.ok);
      else chunks.push({ lines: [...part.ok] });
    } else {
      chunks.push({ region: regions.length });
      regions.push({ base: part.conflict.o, ours: part.conflict.a, theirs: part.conflict.b });
    }
  }
  // Context from the merged text on either side of each region.
  chunks.forEach((chunk, i) => {
    if (chunk.region === undefined) return;
    const prev = chunks[i - 1], next = chunks[i + 1];
    regions[chunk.region].before = prev && prev.lines ? prev.lines.slice(-CONTEXT) : [];
    regions[chunk.region].after = next && next.lines ? next.lines.slice(0, CONTEXT) : [];
  });
  return { chunks, regions };
}

function mergeFiles(base = {}, ours = {}, theirs = {}) {
  const files = {};
  const conflicts = [];
  const paths = [...new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)])].sort();

  for (const path of paths) {
    const b = has(base, path) ? normalizeContent(base[path]) : null;
    const o = has(ours, path) ? normalizeContent(ours[path]) : null;
    const t = has(theirs, path) ? normalizeContent(theirs[path]) : null;
    const fileConflict = reason => conflicts.push({ path, kind: 'file', reason, base: b, ours: o, theirs: t });

    if (b === null) {
      // Not in base: added on one or both sides.
      if (o === null) files[path] = t;
      else if (t === null) files[path] = o;
      else if (o === t) files[path] = o;
      else fileConflict('added-differently');
      continue;
    }
    if (o === null && t === null) continue;          // deleted on both sides
    if (o === null) {                                // deleted on our side
      if (t === b) continue;
      fileConflict('deleted-ours-changed-theirs');
      continue;
    }
    if (t === null) {                                // deleted on their side
      if (o === b) continue;
      fileConflict('deleted-theirs-changed-ours');
      continue;
    }
    if (o === t) { files[path] = o; continue; }      // unchanged, or changed identically
    if (o === b) { files[path] = t; continue; }      // changed on their side only
    if (t === b) { files[path] = o; continue; }      // changed on our side only

    const merged = mergeLines(b, o, t);
    if (!merged.regions.length) files[path] = merged.chunks.map(c => c.lines.join('\n')).join('\n');
    else conflicts.push({ path, kind: 'lines', regions: merged.regions, chunks: merged.chunks });
  }
  return { files, conflicts };
}

module.exports = { mergeFiles, CONTEXT };
