// Restaurant listings (briefs/newborn-swing-brief-milestone-2-listings.md).
// Validation of listing values against a directory's fields, the student and
// teacher state changes, and the public JSON for a directory's data address.
// Writes only to listing_directories / listing_fields / listings.
const pool = require('../db');

const FIELD_TYPES = ['text', 'long_text', 'image', 'choice'];
const TYPE_LABELS = { text: 'Short text', long_text: 'Long text', image: 'Image', choice: 'Choice' };
const LIMITS = { text: 100, long_text: 500, label: 100, help: 200, choice: 60, choices: 30 };
// The data address puts these on every listing itself, so a field can't use them.
const RESERVED_KEYS = new Set(['id', 'url']);
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const DIRECTORY_SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// ── Fields ──

async function directoryById(id) {
  const { rows } = await pool.query('SELECT * FROM listing_directories WHERE id = $1', [id]);
  return rows[0] || null;
}

async function fieldsFor(directoryId) {
  const { rows } = await pool.query(
    'SELECT * FROM listing_fields WHERE directory_id = $1 ORDER BY position, id', [directoryId]
  );
  return rows;
}

function parseChoices(raw) {
  const list = String(raw ?? '').split('\n').map(s => s.trim()).filter(Boolean);
  return [...new Set(list)];
}

// The editable parts of a field (everything but key and type). Returns
// { ok, field } or { ok: false, error }.
function validateFieldEdit(body, type) {
  const label = String(body.label ?? '').trim();
  const help = String(body.help ?? '').trim();
  const choices = type === 'choice' ? parseChoices(body.choices) : [];
  if (!label) return { ok: false, error: 'Give the field a label.' };
  if (label.length > LIMITS.label) return { ok: false, error: `Keep the label to ${LIMITS.label} characters.` };
  if (help.length > LIMITS.help) return { ok: false, error: `Keep the help text to ${LIMITS.help} characters.` };
  if (type === 'choice') {
    if (!choices.length) return { ok: false, error: 'A choice field needs at least one choice, one per line.' };
    if (choices.length > LIMITS.choices) return { ok: false, error: `No more than ${LIMITS.choices} choices.` };
    if (choices.some(c => c.length > LIMITS.choice)) return { ok: false, error: `Keep each choice to ${LIMITS.choice} characters.` };
  }
  return { ok: true, field: { label, help: help || null, required: body.required === 'on' || body.required === true, choices } };
}

function validateNewField(body) {
  const key = String(body.key ?? '').trim();
  const type = String(body.type ?? '');
  if (!KEY_RE.test(key)) return { ok: false, error: 'Keys use letters, digits and underscores, start with a letter or underscore, and are at most 40 characters.' };
  if (RESERVED_KEYS.has(key.toLowerCase())) return { ok: false, error: `"${key}" is used by the data address itself. Pick another key.` };
  if (!FIELD_TYPES.includes(type)) return { ok: false, error: 'Pick a field type.' };
  const rest = validateFieldEdit(body, type);
  if (!rest.ok) return rest;
  return { ok: true, field: { key, type, ...rest.field } };
}

// ── Listing values ──

function cloudinaryUploadPrefix() {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME;
  return cloud ? `https://res.cloudinary.com/${cloud}/image/upload/` : null;
}

// An image value must be an address the app's own upload route produced:
// this Cloudinary account, an image upload, in the newborn-swing folder.
function isOwnUploadUrl(url) {
  const prefix = cloudinaryUploadPrefix();
  if (!prefix || !url.startsWith(prefix)) return false;
  if (!/\/newborn-swing\/[^/?#]+$/.test(url)) return false;
  return !/[\s"'<>\\]/.test(url);
}

// Checks one listing's values against the directory's current fields.
// Limits, image addresses and choices are always checked; required fields
// only when requireAll (Submit for approval, or a teacher's practice edit of
// a required field). Values for keys that are no longer fields are kept, so
// a removed field's data survives in values. Returns { values, errors }.
function validateValues(fields, input, previous, { requireAll }) {
  const values = { ...(previous || {}) };
  const errors = {};
  for (const f of fields) {
    let raw = input[f.key];
    if (Array.isArray(raw)) raw = raw[0];
    let v = String(raw ?? '');
    v = f.type === 'long_text'
      ? v.replace(/\r\n?/g, '\n').split('\n').map(s => s.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim()
      : v.replace(/\s+/g, ' ').trim();

    if (!v) {
      delete values[f.key];
      if (requireAll && f.required) errors[f.key] = `${f.label} is required.`;
      continue;
    }
    if (f.type === 'text' && v.length > LIMITS.text) errors[f.key] = `Keep this to ${LIMITS.text} characters (it's ${v.length}).`;
    else if (f.type === 'long_text' && v.length > LIMITS.long_text) errors[f.key] = `Keep this to ${LIMITS.long_text} characters (it's ${v.length}).`;
    else if (f.type === 'image' && !isOwnUploadUrl(v)) errors[f.key] = 'Upload the picture with the Upload button.';
    else if (f.type === 'choice' && !f.choices.includes(v)) errors[f.key] = `Pick one of the choices for ${f.label}.`;
    values[f.key] = v;
  }
  return { values, errors };
}

// Which current fields differ between two versions of a listing.
function changedFields(fields, values, approved) {
  if (!approved) return [];
  return fields.filter(f => (values[f.key] ?? '') !== (approved[f.key] ?? ''));
}

// The field shown as a listing's title and picture on preview cards: the
// field keyed "name" (else the first text field), and the first image field.
function cardFields(fields) {
  return {
    titleField: fields.find(f => f.key === 'name') || fields.find(f => f.type === 'text') || null,
    imageField: fields.find(f => f.type === 'image') || null,
  };
}

// ── Student status ──

// One short status for the IDE bar and the form page. The words only; no
// listing values ever go into it.
function studentStatus(listing, sitePublished) {
  if (!listing) return { key: 'none', label: 'Not listed yet' };
  const listed = !!listing.approved_values;
  let s;
  if (listing.status === 'approved') s = { key: 'approved', label: 'Your restaurant is listed' };
  else if (listing.status === 'pending') s = { key: 'pending', label: 'Waiting for approval' };
  else if (listing.status === 'declined') s = { key: 'declined', label: 'Declined' };
  else s = listed ? { key: 'listed-draft', label: 'Your restaurant is listed · you have unsubmitted changes' }
                  : { key: 'draft', label: 'Draft' };
  s.listed = listed && !listing.hidden && sitePublished;
  s.hidden = listing.hidden;
  return s;
}

async function sitePublished(projectId) {
  const { rows } = await pool.query(
    'SELECT 1 FROM published_sites WHERE project_id = $1 AND unpublished_at IS NULL', [projectId]
  );
  return rows.length > 0;
}

// Save draft (submit = false) or Submit for approval (submit = true) for the
// project's listing in a directory. Returns { ok, listing } or
// { ok: false, errors, values, error }.
async function saveStudentListing({ directory, project, input, submit }) {
  const fields = await fieldsFor(directory.id);
  const { rows: existingRows } = await pool.query(
    'SELECT * FROM listings WHERE directory_id = $1 AND project_id = $2', [directory.id, project.id]
  );
  const existing = existingRows[0] || null;
  const { values, errors } = validateValues(fields, input, existing && existing.values, { requireAll: submit });

  if (submit && !(await sitePublished(project.id))) {
    return { ok: false, values, errors, error: 'Publish your site before you submit your listing.' };
  }
  if (Object.keys(errors).length) {
    return { ok: false, values, errors, error: 'Some fields need fixing.' };
  }

  const status = submit ? 'pending' : 'draft';
  const { rows } = await pool.query(
    `INSERT INTO listings (directory_id, user_id, project_id, status, values, submitted_at)
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $6 THEN NOW() END)
     ON CONFLICT (directory_id, project_id) DO UPDATE SET
       status = EXCLUDED.status,
       values = EXCLUDED.values,
       submitted_at = CASE WHEN $6 THEN NOW() ELSE listings.submitted_at END,
       decline_note = CASE WHEN $6 THEN NULL ELSE listings.decline_note END,
       updated_at = NOW()
     RETURNING *`,
    [directory.id, project.user_id, project.id, status, JSON.stringify(values), submit]
  );
  return { ok: true, listing: rows[0] };
}

// ── Teacher actions ──

async function approve(listingId, teacherId) {
  const { rowCount } = await pool.query(
    `UPDATE listings SET status = 'approved', approved_values = values, approved_at = NOW(),
       first_approved_at = COALESCE(first_approved_at, NOW()), decline_note = NULL,
       decided_by = $2, updated_at = NOW()
     WHERE id = $1 AND status = 'pending'`,
    [listingId, teacherId]
  );
  return rowCount > 0;
}

async function decline(listingId, teacherId, note) {
  const { rowCount } = await pool.query(
    `UPDATE listings SET status = 'declined', decline_note = $3, decided_by = $2, updated_at = NOW()
     WHERE id = $1 AND status = 'pending'`,
    [listingId, teacherId, note]
  );
  return rowCount > 0;
}

async function setHidden(listingId, hidden) {
  await pool.query('UPDATE listings SET hidden = $2, updated_at = NOW() WHERE id = $1', [listingId, hidden]);
}

// Teacher edits a practice listing directly: the new values are live at once.
// url is a stored value for practice listings (they have no published site).
async function savePracticeListing(listing, fields, input) {
  const { values, errors } = validateValues(fields, input, listing.values, { requireAll: true });
  const url = String(input.url ?? '').trim();
  if (url && !/^https?:\/\/[^\s"'<>]+$/.test(url)) errors.url = 'The address must start with http:// or https://.';
  if (Object.keys(errors).length) return { ok: false, values: { ...values, url }, errors };
  if (url) values.url = url; else delete values.url;
  await pool.query(
    `UPDATE listings SET values = $2, approved_values = $2, approved_at = NOW(), updated_at = NOW() WHERE id = $1`,
    [listing.id, JSON.stringify(values)]
  );
  return { ok: true };
}

// ── Public data address ──

// One object per live listing: id, url, then every current field that has a
// value, in field order. Never names, emails, ids other than the listing's,
// notes, or unapproved values.
async function publicListings(publicSlug, origin) {
  const { rows: dirs } = await pool.query(
    'SELECT * FROM listing_directories WHERE public_slug = $1', [publicSlug]
  );
  const directory = dirs[0];
  if (!directory) return null;

  const fields = await fieldsFor(directory.id);
  const { rows } = await pool.query(
    `SELECT l.id, l.approved_values, ps.slug AS site_slug
     FROM listings l
     LEFT JOIN published_sites ps ON ps.project_id = l.project_id AND ps.unpublished_at IS NULL
     WHERE l.directory_id = $1
       AND l.approved_values IS NOT NULL
       AND NOT l.hidden
       AND (l.project_id IS NULL OR ps.id IS NOT NULL)
     ORDER BY l.first_approved_at ASC, l.id ASC`,
    [directory.id]
  );

  return rows.map(r => {
    const item = { id: r.id };
    const url = r.site_slug ? `${origin}/site/${r.site_slug}/` : r.approved_values.url;
    if (url) item.url = url;
    for (const f of fields) {
      const v = r.approved_values[f.key];
      if (v !== undefined && v !== null && v !== '') item[f.key] = v;
    }
    return item;
  });
}

module.exports = {
  FIELD_TYPES, TYPE_LABELS, LIMITS, RESERVED_KEYS, DIRECTORY_SLUG_RE,
  directoryById, fieldsFor, validateNewField, validateFieldEdit,
  validateValues, changedFields, cardFields, studentStatus, sitePublished,
  saveStudentListing, approve, decline, setHidden, savePracticeListing,
  publicListings,
};
