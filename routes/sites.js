// Public published sites: /site/<slug>/<path>
// (briefs/newborn-swing-brief-milestone-1-site-publishing.md, "Serving" and
// section 4).
//
// Mounted in server.js BEFORE the session and passport middleware, so nothing
// here reads or creates a session. Every response carries a CSP sandbox
// without allow-same-origin: the student's page runs in an opaque origin and
// can't use the visitor's Newborn Swing cookies or read app responses.
const express = require('express');
const path = require('path');
const pool = require('../db');

const router = express.Router();

const SANDBOX_CSP = 'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox';

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
};

function plainPage(title, message) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body { font-family: sans-serif; display: flex; align-items: center; justify-content: center;
         min-height: 100vh; margin: 0; background: #f6f3ee; color: #333; text-align: center; }
  h1 { font-size: 1.6rem; margin: 0 0 0.5rem; }
  p { margin: 0; color: #666; }
</style>
</head>
<body><main><h1>${title}</h1><p>${message}</p></main></body>
</html>`;
}

const CLOSED_PAGE = plainPage('This restaurant is closed', 'There is no website at this address right now.');
const NOT_FOUND_PAGE = plainPage('Page not found', 'This restaurant has no page at this address.');

router.use(async (req, res, next) => {
  res.set({
    'Content-Security-Policy': SANDBOX_CSP,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache',
  });
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).type('text/plain').send('Method not allowed');
  }

  // req.path is relative to the /site mount: "/<slug>" or "/<slug>/<file path>"
  const match = /^\/([^/]+)(\/.*)?$/.exec(req.path);
  if (!match) return res.status(404).type('html').send(CLOSED_PAGE);

  const slug = match[1].toLowerCase();
  if (match[2] === undefined) {
    // No trailing slash: redirect so the page's relative links resolve
    // under /site/<slug>/ instead of /site/.
    const q = req.originalUrl.indexOf('?');
    const query = q >= 0 ? req.originalUrl.slice(q) : '';
    return res.redirect(301, `/site/${encodeURIComponent(slug)}/${query}`);
  }

  let filePath;
  try {
    filePath = decodeURIComponent(match[2].slice(1));
  } catch {
    return res.status(404).type('html').send(NOT_FOUND_PAGE);
  }
  if (filePath === '' || filePath.endsWith('/')) filePath += 'index.html';

  try {
    const { rows: sites } = await pool.query(
      'SELECT id FROM published_sites WHERE slug = $1 AND unpublished_at IS NULL', [slug]
    );
    if (!sites.length) return res.status(404).type('html').send(CLOSED_PAGE);

    const { rows } = await pool.query(
      `SELECT b.content FROM published_site_files f
       JOIN blobs b ON b.hash = f.blob_hash
       WHERE f.site_id = $1 AND f.path = $2`,
      [sites[0].id, filePath]
    );
    if (!rows.length) return res.status(404).type('html').send(NOT_FOUND_PAGE);

    const type = CONTENT_TYPES[path.extname(filePath).toLowerCase()] || 'text/plain; charset=utf-8';
    res.set('Content-Type', type).send(rows[0].content);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
