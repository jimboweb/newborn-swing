// The public listings data address: GET /listings/<public_slug>.json
// (briefs/newborn-swing-brief-milestone-2-listings.md, "The listings data
// address"). Mounted in server.js before the session middleware, so it never
// reads a session. CORS is open because published sites (CSP sandbox) and the
// IDE preview fetch it, and sandboxed pages have an opaque origin.
const express = require('express');
const { publicListings } = require('../lib/listings');

const router = express.Router();

router.use((req, res, next) => {
  res.set({
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  next();
});

router.options('/:file', (req, res) => {
  res.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.status(204).end();
});

router.get('/:file', async (req, res, next) => {
  try {
    const match = /^([a-z0-9-]+)\.json$/.exec(req.params.file);
    const items = match
      ? await publicListings(match[1], `${req.protocol}://${req.get('host')}`)
      : null;
    if (!items) return res.status(404).json([]);
    res.json(items);
  } catch (err) { next(err); }
});

module.exports = router;
