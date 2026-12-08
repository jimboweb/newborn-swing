// Teacher pages for listing directories
// (briefs/newborn-swing-brief-milestone-2-listings.md):
//   /admin/directories                    directories, counts, create form
//   /admin/directories/:id/fields         the Listing fields page
//   /admin/directories/:id/listings       the Listings page (queue + all);
//                                         practice directories: direct edits
// Every route here is teacher-only (router.use below), whatever buttons a
// page does or doesn't show.
const express = require('express');
const pool = require('../db');
const { requireTeacher } = require('../middleware/auth');
const listings = require('../lib/listings');

const router = express.Router();
router.use(requireTeacher);

const MESSAGES = {
  created: 'Directory created.',
  'field-added': 'Field added.',
  'field-saved': 'Field saved.',
  'field-removed': 'Field removed.',
  approved: 'Listing approved.',
  declined: 'Listing declined.',
  hidden: 'Listing hidden from the data address.',
  shown: 'Listing is back in the data address.',
  'practice-saved': 'Practice listing saved.',
  stale: 'That listing changed since the page loaded, so nothing was done. Check it again.',
};

async function loadDirectory(req, res, next) {
  try {
    const directory = await listings.directoryById(req.params.id);
    if (!directory) return res.status(404).send('Directory not found');
    req.directory = directory;
    next();
  } catch (err) { next(err); }
}

async function loadListing(req, res, next) {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM listings WHERE id = $1 AND directory_id = $2', [req.params.lid, req.directory.id]
    );
    if (!rows.length) return res.status(404).send('Listing not found');
    req.listing = rows[0];
    next();
  } catch (err) { next(err); }
}

// ── Directories ──

async function renderDirectories(req, res, { error = null, form = {}, status = 200 } = {}) {
  const { rows } = await pool.query(`
    SELECT d.*,
      COUNT(l.id) FILTER (WHERE l.status = 'pending') AS pending,
      COUNT(l.id) FILTER (WHERE l.status = 'draft' AND l.approved_values IS NOT NULL) AS unsubmitted,
      COUNT(l.id) FILTER (WHERE l.approved_values IS NOT NULL AND NOT l.hidden) AS approved,
      COUNT(l.id) AS total
    FROM listing_directories d
    LEFT JOIN listings l ON l.directory_id = d.id
    GROUP BY d.id
    ORDER BY d.is_practice, d.id`);
  res.status(status).render('admin-directories', {
    directories: rows, error, form, message: MESSAGES[req.query.msg] || null,
  });
}

router.get('/', async (req, res, next) => {
  try { await renderDirectories(req, res); } catch (err) { next(err); }
});

router.post('/', async (req, res, next) => {
  try {
    const name = String(req.body.name ?? '').trim();
    const slug = String(req.body.public_slug ?? '').trim().toLowerCase();
    const form = { name, public_slug: slug };
    let error = null;
    if (!name || name.length > 100) error = 'Give the directory a name (up to 100 characters).';
    else if (slug.length < 3 || slug.length > 40 || !listings.DIRECTORY_SLUG_RE.test(slug)) {
      error = 'The public slug uses 3 to 40 lowercase letters, digits and single hyphens, like restaurant-row.';
    }
    if (error) return renderDirectories(req, res, { error, form, status: 400 });
    try {
      await pool.query('INSERT INTO listing_directories (name, public_slug) VALUES ($1, $2)', [name, slug]);
    } catch (err) {
      if (err.code === '23505') {
        return renderDirectories(req, res, { error: `"${slug}" is already used by another directory.`, form, status: 400 });
      }
      throw err;
    }
    res.redirect('/admin/directories?msg=created');
  } catch (err) { next(err); }
});

// ── Listing fields ──

async function renderFields(req, res, { error = null, form = {}, editError = null, status = 200 } = {}) {
  const fields = await listings.fieldsFor(req.directory.id);
  res.status(status).render('admin-listing-fields', {
    directory: req.directory, fields, error, form, editError,
    types: listings.FIELD_TYPES, typeLabels: listings.TYPE_LABELS,
    message: MESSAGES[req.query.msg] || null,
  });
}

router.get('/:id/fields', loadDirectory, async (req, res, next) => {
  try { await renderFields(req, res); } catch (err) { next(err); }
});

router.post('/:id/fields', loadDirectory, async (req, res, next) => {
  try {
    const result = listings.validateNewField(req.body);
    if (!result.ok) return renderFields(req, res, { error: result.error, form: req.body, status: 400 });
    const f = result.field;
    try {
      await pool.query(
        `INSERT INTO listing_fields (directory_id, position, key, label, type, choices, required, help)
         VALUES ($1, (SELECT COALESCE(MAX(position) + 1, 0) FROM listing_fields WHERE directory_id = $1),
                 $2, $3, $4, $5, $6, $7)`,
        [req.directory.id, f.key, f.label, f.type, f.choices, f.required, f.help]
      );
    } catch (err) {
      if (err.code === '23505') {
        return renderFields(req, res, { error: `This directory already has a field with the key "${f.key}".`, form: req.body, status: 400 });
      }
      throw err;
    }
    res.redirect(`/admin/directories/${req.directory.id}/fields?msg=field-added`);
  } catch (err) { next(err); }
});

async function loadField(req, res, next) {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM listing_fields WHERE id = $1 AND directory_id = $2', [req.params.fid, req.directory.id]
    );
    if (!rows.length) return res.status(404).send('Field not found');
    req.field = rows[0];
    next();
  } catch (err) { next(err); }
}

// Label, help, required and choices only. The key and type are never read
// from the request, so they can't change after the field is created.
router.post('/:id/fields/:fid', loadDirectory, loadField, async (req, res, next) => {
  try {
    const result = listings.validateFieldEdit(req.body, req.field.type);
    if (!result.ok) return renderFields(req, res, { editError: { id: req.field.id, error: result.error }, status: 400 });
    const f = result.field;
    await pool.query(
      'UPDATE listing_fields SET label = $2, help = $3, required = $4, choices = $5 WHERE id = $1',
      [req.field.id, f.label, f.help, f.required, f.choices]
    );
    res.redirect(`/admin/directories/${req.directory.id}/fields?msg=field-saved#field-${req.field.id}`);
  } catch (err) { next(err); }
});

router.post('/:id/fields/:fid/move', loadDirectory, loadField, async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: fields } = await client.query(
      'SELECT id FROM listing_fields WHERE directory_id = $1 ORDER BY position, id FOR UPDATE', [req.directory.id]
    );
    const ids = fields.map(f => f.id);
    const i = ids.indexOf(req.field.id);
    const j = req.body.dir === 'up' ? i - 1 : i + 1;
    if (j >= 0 && j < ids.length) {
      [ids[i], ids[j]] = [ids[j], ids[i]];
      // Renumber everything so positions stay 0..n-1 with no ties.
      for (const [pos, id] of ids.entries()) {
        await client.query('UPDATE listing_fields SET position = $2 WHERE id = $1', [id, pos]);
      }
    }
    await client.query('COMMIT');
    res.redirect(`/admin/directories/${req.directory.id}/fields#field-${req.field.id}`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

// Removes the question only. Saved answers for its key stay in each
// listing's values and approved_values; they stop appearing in the form and
// the data address.
router.post('/:id/fields/:fid/delete', loadDirectory, loadField, async (req, res, next) => {
  try {
    await pool.query('DELETE FROM listing_fields WHERE id = $1', [req.field.id]);
    res.redirect(`/admin/directories/${req.directory.id}/fields?msg=field-removed`);
  } catch (err) { next(err); }
});

// ── Listings ──

const FILTERS = {
  all: { label: 'All', test: () => true },
  pending: { label: 'Waiting for approval', test: l => l.status === 'pending' },
  unsubmitted: { label: 'Unsubmitted changes', test: l => l.status === 'draft' && l.approved_values },
  approved: { label: 'Approved', test: l => l.status === 'approved' },
  declined: { label: 'Declined', test: l => l.status === 'declined' },
  draft: { label: 'Draft, never approved', test: l => l.status === 'draft' && !l.approved_values },
  hidden: { label: 'Hidden', test: l => l.hidden },
};

async function renderListings(req, res, { practiceErrors = null, status = 200 } = {}) {
  const fields = await listings.fieldsFor(req.directory.id);
  const { rows } = await pool.query(
    `SELECT l.*, u.name AS student_name, ps.slug AS site_slug,
            (ps.id IS NOT NULL AND ps.unpublished_at IS NULL) AS site_live
     FROM listings l
     LEFT JOIN users u ON u.id = l.user_id
     LEFT JOIN published_sites ps ON ps.project_id = l.project_id
     WHERE l.directory_id = $1
     ORDER BY l.first_approved_at ASC NULLS LAST, l.created_at ASC, l.id ASC`,
    [req.directory.id]
  );
  for (const l of rows) {
    l.changed = listings.changedFields(fields, l.values, l.approved_values).map(f => f.key);
  }
  const pending = rows.filter(l => l.status === 'pending')
    .sort((a, b) => new Date(a.submitted_at) - new Date(b.submitted_at));
  const filter = FILTERS[req.query.status] ? req.query.status : 'all';
  const counts = Object.fromEntries(Object.entries(FILTERS).map(([k, f]) => [k, rows.filter(f.test).length]));

  res.status(status).render('admin-listings', {
    directory: req.directory, fields, ...listings.cardFields(fields),
    pending, all: rows.filter(FILTERS[filter].test), filter, filters: FILTERS, counts,
    practiceErrors, message: MESSAGES[req.query.msg] || null,
  });
}

router.get('/:id/listings', loadDirectory, async (req, res, next) => {
  try { await renderListings(req, res); } catch (err) { next(err); }
});

function backToListings(req, msg) {
  const status = req.body.return_status && FILTERS[req.body.return_status] ? `&status=${req.body.return_status}` : '';
  return `/admin/directories/${req.directory.id}/listings?msg=${msg}${status}`;
}

router.post('/:id/listings/:lid/approve', loadDirectory, loadListing, async (req, res, next) => {
  try {
    if (req.directory.is_practice) return res.status(400).send('Practice listings are edited directly.');
    const ok = await listings.approve(req.listing.id, req.user.id);
    res.redirect(backToListings(req, ok ? 'approved' : 'stale'));
  } catch (err) { next(err); }
});

router.post('/:id/listings/:lid/decline', loadDirectory, loadListing, async (req, res, next) => {
  try {
    if (req.directory.is_practice) return res.status(400).send('Practice listings are edited directly.');
    const note = String(req.body.note ?? '').trim();
    if (!note) return res.status(400).send('A note is required to decline a listing. Go back and add one.');
    if (note.length > 1000) return res.status(400).send('Keep the note to 1,000 characters.');
    const ok = await listings.decline(req.listing.id, req.user.id, note);
    res.redirect(backToListings(req, ok ? 'declined' : 'stale'));
  } catch (err) { next(err); }
});

router.post('/:id/listings/:lid/hide', loadDirectory, loadListing, async (req, res, next) => {
  try {
    await listings.setHidden(req.listing.id, true);
    res.redirect(backToListings(req, 'hidden'));
  } catch (err) { next(err); }
});

router.post('/:id/listings/:lid/show', loadDirectory, loadListing, async (req, res, next) => {
  try {
    await listings.setHidden(req.listing.id, false);
    res.redirect(backToListings(req, 'shown'));
  } catch (err) { next(err); }
});

router.post('/:id/listings/:lid/edit', loadDirectory, loadListing, async (req, res, next) => {
  try {
    if (!req.directory.is_practice) return res.status(400).send("Students' listings change through their own form and the approval queue.");
    const fields = await listings.fieldsFor(req.directory.id);
    const input = {};
    for (const [k, v] of Object.entries(req.body)) if (k.startsWith('f_')) input[k.slice(2)] = v;
    input.url = req.body.url;
    const result = await listings.savePracticeListing(req.listing, fields, input);
    if (!result.ok) {
      return renderListings(req, res, {
        practiceErrors: { id: req.listing.id, values: result.values, errors: result.errors }, status: 400,
      });
    }
    res.redirect(`/admin/directories/${req.directory.id}/listings?msg=practice-saved#listing-${req.listing.id}`);
  } catch (err) { next(err); }
});

module.exports = router;
