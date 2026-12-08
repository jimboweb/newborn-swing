// The student's "List my restaurant" page for their restaurant project
// (briefs/newborn-swing-brief-milestone-2-listings.md):
//   GET  /projects/:id/listing[?directory=<id>]  the form
//   POST /projects/:id/listing                    Save draft / Submit for approval
//   GET  /projects/:id/listing/status             short status for the IDE bar
// Owner only, restaurant projects only, non-practice directories only.
const express = require('express');
const pool = require('../db');
const { requireAuth } = require('../middleware/auth');
const listings = require('../lib/listings');

const router = express.Router();

async function loadOwnRestaurant(req, res, next) {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM projects WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]
    );
    if (!rows.length) return res.status(404).send('Project not found');
    if (rows[0].kind !== 'restaurant') return res.status(400).send('Only your restaurant website can be listed.');
    req.project = rows[0];
    next();
  } catch (err) { next(err); }
}

async function openDirectories() {
  const { rows } = await pool.query(
    'SELECT * FROM listing_directories WHERE NOT is_practice ORDER BY id'
  );
  return rows;
}

async function listingFor(directoryId, projectId) {
  const { rows } = await pool.query(
    'SELECT * FROM listings WHERE directory_id = $1 AND project_id = $2', [directoryId, projectId]
  );
  return rows[0] || null;
}

async function siteFor(projectId) {
  const { rows } = await pool.query('SELECT * FROM published_sites WHERE project_id = $1', [projectId]);
  return rows[0] || null;
}

// Picks the directory the page is about: the one asked for, else the only
// one. With several and none asked for, the page shows a chooser.
function pickDirectory(directories, requested) {
  if (requested) return directories.find(d => String(d.id) === String(requested)) || null;
  return directories.length === 1 ? directories[0] : null;
}

async function renderForm(req, res, { directory, values, errors = {}, error = null, notice = null, status = 200 }) {
  const directories = await openDirectories();
  const site = await siteFor(req.project.id);
  const published = !!(site && !site.unpublished_at);
  const view = {
    project: req.project, directories, directory, fields: [], listing: null,
    values: {}, errors, error, notice, published, site, listingStatus: null, changed: [],
    choices: [],
  };
  if (!directory) {
    // Chooser: each open directory with this project's status in it.
    view.choices = await Promise.all(directories.map(async d => ({
      directory: d,
      status: listings.studentStatus(await listingFor(d.id, req.project.id), published),
    })));
    return res.status(status).render('listing-form', view);
  }
  const fields = await listings.fieldsFor(directory.id);
  const listing = await listingFor(directory.id, req.project.id);
  view.fields = fields;
  view.listing = listing;
  view.values = values || (listing ? listing.values : {});
  view.listingStatus = listings.studentStatus(listing, published);
  view.changed = listing ? listings.changedFields(fields, listing.values, listing.approved_values).map(f => f.key) : [];
  res.status(status).render('listing-form', view);
}

router.get('/:id/listing/status', requireAuth, loadOwnRestaurant, async (req, res, next) => {
  try {
    const directories = await openDirectories();
    if (!directories.length) return res.json({ open: false });
    const published = await listings.sitePublished(req.project.id);
    // With several directories, report the most recently changed listing.
    const { rows } = await pool.query(
      `SELECT * FROM listings WHERE project_id = $1 AND directory_id = ANY($2)
       ORDER BY updated_at DESC LIMIT 1`,
      [req.project.id, directories.map(d => d.id)]
    );
    const s = listings.studentStatus(rows[0] || null, published);
    res.json({ open: true, key: s.key, label: s.label });
  } catch (err) { next(err); }
});

router.get('/:id/listing', requireAuth, loadOwnRestaurant, async (req, res, next) => {
  try {
    const directories = await openDirectories();
    const directory = pickDirectory(directories, req.query.directory);
    const notice = req.query.saved === 'draft' ? 'Draft saved.'
      : req.query.saved === 'submitted' ? 'Submitted for approval.' : null;
    await renderForm(req, res, { directory, notice });
  } catch (err) { next(err); }
});

router.post('/:id/listing', requireAuth, loadOwnRestaurant, async (req, res, next) => {
  try {
    const directories = await openDirectories();
    const directory = pickDirectory(directories, req.body.directory_id);
    if (!directory) return res.status(400).send('Pick a directory to list your restaurant in.');
    const submit = req.body.action === 'submit';
    const input = {};
    for (const [k, v] of Object.entries(req.body)) {
      if (k.startsWith('f_')) input[k.slice(2)] = v;
    }
    const result = await listings.saveStudentListing({ directory, project: req.project, input, submit });
    if (!result.ok) {
      return renderForm(req, res, {
        directory, values: result.values, errors: result.errors, error: result.error, status: 400,
      });
    }
    res.redirect(`/projects/${req.project.id}/listing?directory=${directory.id}&saved=${submit ? 'submitted' : 'draft'}`);
  } catch (err) { next(err); }
});

module.exports = router;
