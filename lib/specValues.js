// Turns the text students type into the spec example form into stored
// values. Shared by spec mode (routes/specmode.js) and open specs
// (routes/openspec.js).
const { isTaggedDict, DICT_TAG } = require('./specRunner');

// Best-effort text -> JS value coercion for the structured spec form, so
// students never type Python/JSON syntax (see brief's "boilerplate risk").
// A list/dict value never reaches this as hand-typed text either — the
// value editor in spec-hub.ejs folds its rows into real JSON (a leading
// `[` or `{`) right before the form submits, and that's the one case
// below that IS syntax, just never syntax a student had to write.
// Rewrites a Python list/dict literal as JSON: single-quoted strings become
// double-quoted, and bare True/False/None become true/false/null. Students
// type Python, so [True, None] or {'a': 1} must parse the same as their JSON
// spellings. Words inside strings are left alone.
function pyLiteralToJson(s) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"' || ch === "'") {
      let str = '';
      i++;
      while (i < s.length && s[i] !== ch) {
        if (s[i] === '\\' && i + 1 < s.length) { str += s[i] + s[i + 1]; i += 2; continue; }
        str += s[i++];
      }
      i++; // closing quote
      // Re-quote with double quotes: unescape \' and escape bare ".
      out += '"' + str.replace(/\\'/g, "'").replace(/(^|[^\\])"/g, '$1\\"') + '"';
      continue;
    }
    const word = /^[A-Za-z_]\w*/.exec(s.slice(i));
    if (word) {
      const w = word[0];
      out += w === 'True' ? 'true' : w === 'False' ? 'false' : w === 'None' ? 'null' : w;
      i += w.length;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function coerceValue(raw) {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (s === '') return null;
  // Accept both the Python spelling students write and the JSON spelling.
  if (s === 'True' || s === 'true') return true;
  if (s === 'False' || s === 'false') return false;
  if (s === 'None' || s === 'null') return null;
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  if (/^-?\d+\.\d+$/.test(s)) return parseFloat(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  if ((s.startsWith('[') && s.endsWith(']')) || (s.startsWith('{') && s.endsWith('}'))) {
    try { return toStoredValue(JSON.parse(s)); } catch { /* maybe Python syntax — try that next */ }
    try { return toStoredValue(JSON.parse(pyLiteralToJson(s))); } catch { /* not a literal — fall through as a bare string */ }
  }
  return s;
}

// Every dict is stored as ordered [key, value] pairs (see DICT_TAG in
// lib/specRunner.js) so integer keys and entry order survive JSONB. The
// value editor already sends that shape; a dict typed as JSON text into a
// plain Value box arrives as an ordinary object and is converted here.
function toStoredValue(v) {
  if (Array.isArray(v)) return v.map(toStoredValue);
  if (v && typeof v === 'object') {
    if (isTaggedDict(v)) {
      const pairs = v[DICT_TAG].filter(p => Array.isArray(p) && p.length === 2);
      return { [DICT_TAG]: pairs.map(([k, val]) => [toStoredValue(k), toStoredValue(val)]) };
    }
    return { [DICT_TAG]: Object.entries(v).map(([k, val]) => [k, toStoredValue(val)]) };
  }
  return v;
}

module.exports = { coerceValue, toStoredValue };
