// Shared rules for team project file maps ({ path: content }).
// briefs/newborn-swing-brief-milestone-3-team-core.md, section 4.

const MAX_PATH = 100;
const MAX_FILES = 50;
const MAX_FILE_CHARS = 200000;

// Windows (\r\n) and old Mac (\r) line endings become \n, so they never show
// up as differences, and the same text always hashes the same.
function normalizeContent(content) {
  return String(content == null ? '' : content).replace(/\r\n?/g, '\n');
}

// Paths are relative, use '/', never start with '/', never contain '..',
// and, for now, have no folders at all (the IDE has none). So a valid path
// is a single plain file name.
function pathError(path) {
  if (typeof path !== 'string' || !path) return 'A file needs a name.';
  if (path.length > MAX_PATH) return `File names can be at most ${MAX_PATH} characters.`;
  if (path.includes('/') || path.includes('\\')) return 'File names can\'t contain folders.';
  if (path === '.' || path === '..' || path.includes('..')) return 'File names can\'t contain "..".';
  if (/[\x00-\x1f\x7f]/.test(path)) return 'File names can\'t contain control characters.';
  if (path.trim() !== path) return 'File names can\'t start or end with a space.';
  return null;
}

// Validates and normalizes a { path: content } map. Throws Error with a
// readable message on bad input; returns a new map with normalized content.
function normalizeFileMap(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('Files must be a { path: content } map.');
  const paths = Object.keys(files);
  if (paths.length > MAX_FILES) throw new Error(`A project can have at most ${MAX_FILES} files.`);
  const out = {};
  for (const path of paths) {
    const err = pathError(path);
    if (err) throw new Error(`${err} (${JSON.stringify(path).slice(0, 60)})`);
    const content = normalizeContent(files[path]);
    if (content.length > MAX_FILE_CHARS) throw new Error(`${path} is too large.`);
    out[path] = content;
  }
  return out;
}

const has = (map, key) => Object.prototype.hasOwnProperty.call(map, key);

module.exports = { MAX_PATH, MAX_FILES, MAX_FILE_CHARS, normalizeContent, pathError, normalizeFileMap, has };
