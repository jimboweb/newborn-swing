// Publish controls for a restaurant project
// (briefs/newborn-swing-brief-milestone-1-site-publishing.md):
//   GET   /projects/:id/site            status for the IDE
//   POST  /projects/:id/site/publish    { restaurantName } on first publish
//   POST  /projects/:id/site/unpublish
//   PATCH /projects/:id/site/slug       { slug }  (teacher only)
// The owner or a teacher may use the first three. Only 'restaurant' projects
// can be published.
const express = require('express');
const pool = require('../db');
const { requireAuth, requireTeacher } = require('../middleware/auth');
const sites = require('../lib/publishedSites');

const router = express.Router();

async function loadPublishableProject(req, res, next) {
  try {
    const { rows } = await pool.query('SELECT * FROM projects WHERE id = $1', [req.params.id]);
    const project = rows[0];
    const allowed = project && (project.user_id === req.user.id || req.user.role === 'teacher');
    if (!allowed) return res.status(404).json({ error: 'Project not found' });
    if (project.kind !== 'restaurant') {
      return res.status(400).json({ error: 'Only your restaurant website can be published.' });
    }
    req.project = project;
    next();
  } catch (err) { next(err); }
}

router.get('/:id/site', requireAuth, loadPublishableProject, async (req, res, next) => {
  try {
    res.json(await sites.siteStatus(req.project.id));
  } catch (err) { next(err); }
});

router.post('/:id/site/publish', requireAuth, loadPublishableProject, async (req, res, next) => {
  try {
    const result = await sites.publish(req.project, req.body && req.body.restaurantName);
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json(await sites.siteStatus(req.project.id));
  } catch (err) { next(err); }
});

router.post('/:id/site/unpublish', requireAuth, loadPublishableProject, async (req, res, next) => {
  try {
    await sites.unpublish(req.project.id);
    res.json(await sites.siteStatus(req.project.id));
  } catch (err) { next(err); }
});

router.patch('/:id/site/slug', requireTeacher, loadPublishableProject, async (req, res, next) => {
  try {
    const slug = String((req.body && req.body.slug) || '').trim().toLowerCase();
    const result = await sites.changeSlug(req.project.id, slug);
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json(await sites.siteStatus(req.project.id));
  } catch (err) { next(err); }
});

module.exports = router;
