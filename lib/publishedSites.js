// Site publishing (briefs/newborn-swing-brief-milestone-1-site-publishing.md).
// Snapshots a project's saved files into blobs / published_site_files and
// works out slugs. Only the three new tables are ever written; the project's
// own files are only read.
const crypto = require('crypto');
const pool = require('../db');

const SLUG_MIN = 3;
const SLUG_MAX = 40;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// Slugs that would read as part of the app, or be confusing in an address.
const RESERVED_SLUGS = new Set([
  'admin', 'api', 'site', 'sites', 'login', 'logout', 'signin', 'signout',
  'auth', 'dashboard', 'projects', 'project', 'problems', 'classes', 'sequences',
  'cards', 'spec', 'open-spec', 'students', 'student', 'teacher', 'teachers',
  'img', 'images', 'static', 'public', 'assets', 'www', 'help', 'support',
  'newborn-swing', 'index', 'home', 'settings', 'account', 'null', 'undefined',
]);

function hashContent(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

// "Joe's Café & Grill!" -> "joes-cafe-grill". May return '' or something
// shorter than SLUG_MIN; the caller decides what that means.
function slugify(name) {
  return String(name || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '') // é -> e
    .toLowerCase()
    .replace(/['’]/g, '')                               // joe's -> joes
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');
}

// A slug a teacher typed: must already be in final form.
function validateSlug(slug) {
  if (typeof slug !== 'string' || slug.length < SLUG_MIN || slug.length > SLUG_MAX) {
    return `Use ${SLUG_MIN} to ${SLUG_MAX} characters.`;
  }
  if (!SLUG_RE.test(slug)) return 'Use only lowercase letters, digits and single hyphens between them.';
  if (RESERVED_SLUGS.has(slug)) return `"${slug}" is reserved. Pick another.`;
  return null;
}

// First free slug for base, trying base, base-2, base-3 ... Reserved words
// count as taken, so "admin" becomes "admin-2" rather than ever being used.
async function freeSlug(client, base) {
  for (let n = 1; n < 1000; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const candidate = base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/, '') + suffix;
    if (RESERVED_SLUGS.has(candidate)) continue;
    const { rows } = await client.query('SELECT 1 FROM published_sites WHERE slug = $1', [candidate]);
    if (!rows.length) return candidate;
  }
  throw new Error('Could not find a free slug');
}

async function siteForProject(projectId, client = pool) {
  const { rows } = await client.query('SELECT * FROM published_sites WHERE project_id = $1', [projectId]);
  return rows[0] || null;
}

// The publish status the IDE shows. changed compares the hashes of the
// project's current saved files (paths included) with the snapshot.
async function siteStatus(projectId) {
  const site = await siteForProject(projectId);
  if (!site) return { published: false, everPublished: false };

  const [{ rows: current }, { rows: snapshot }] = await Promise.all([
    pool.query('SELECT path, content FROM files WHERE project_id = $1', [projectId]),
    pool.query('SELECT path, blob_hash FROM published_site_files WHERE site_id = $1', [site.id]),
  ]);
  const snap = new Map(snapshot.map(r => [r.path, r.blob_hash]));
  const changed = current.length !== snap.size
    || current.some(f => snap.get(f.path) !== hashContent(f.content));

  return {
    published: !site.unpublished_at,
    everPublished: true,
    slug: site.slug,
    url: `/site/${site.slug}/`,
    publishedAt: site.published_at,
    unpublishedAt: site.unpublished_at,
    changed,
  };
}

// Snapshot the project's saved files and make the site live, in one
// transaction. restaurantName is only used (and required) on first publish.
// Returns { ok: true } or { ok: false, error }.
async function publish(project, restaurantName) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize publishes of the same project (double-click, two tabs).
    await client.query('SELECT pg_advisory_xact_lock($1)', [project.id]);

    let site = await siteForProject(project.id, client);
    if (!site) {
      const base = slugify(restaurantName);
      if (base.length < SLUG_MIN) {
        await client.query('ROLLBACK');
        return { ok: false, error: `Give your restaurant a name with at least ${SLUG_MIN} letters or digits.` };
      }
      // Two different projects can race for the same slug; the unique index
      // catches that, and the whole transaction is retried by the caller.
      const slug = await freeSlug(client, base);
      const { rows } = await client.query(
        `INSERT INTO published_sites (project_id, user_id, slug) VALUES ($1, $2, $3) RETURNING *`,
        [project.id, project.user_id, slug]
      );
      site = rows[0];
    } else {
      await client.query(
        'UPDATE published_sites SET published_at = NOW(), unpublished_at = NULL WHERE id = $1',
        [site.id]
      );
    }

    const { rows: files } = await client.query(
      'SELECT path, content FROM files WHERE project_id = $1', [project.id]
    );
    await client.query('DELETE FROM published_site_files WHERE site_id = $1', [site.id]);
    for (const f of files) {
      const hash = hashContent(f.content);
      await client.query(
        'INSERT INTO blobs (hash, content) VALUES ($1, $2) ON CONFLICT (hash) DO NOTHING',
        [hash, f.content]
      );
      await client.query(
        'INSERT INTO published_site_files (site_id, path, blob_hash) VALUES ($1, $2, $3)',
        [site.id, f.path, hash]
      );
    }

    await client.query('COMMIT');
    return { ok: true };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function publishWithRetry(project, restaurantName) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await publish(project, restaurantName);
    } catch (err) {
      if (err.code === '23505' && attempt < 3) continue; // slug taken mid-publish
      throw err;
    }
  }
}

async function unpublish(projectId) {
  await pool.query(
    'UPDATE published_sites SET unpublished_at = NOW() WHERE project_id = $1 AND unpublished_at IS NULL',
    [projectId]
  );
}

// Teacher only. Returns { ok: true } or { ok: false, error }.
async function changeSlug(projectId, slug) {
  const error = validateSlug(slug);
  if (error) return { ok: false, error };
  try {
    const { rowCount } = await pool.query(
      'UPDATE published_sites SET slug = $1 WHERE project_id = $2', [slug, projectId]
    );
    if (!rowCount) return { ok: false, error: 'This project has never been published.' };
    return { ok: true };
  } catch (err) {
    if (err.code === '23505') return { ok: false, error: `"${slug}" is already taken.` };
    throw err;
  }
}

module.exports = {
  RESERVED_SLUGS, hashContent, slugify, validateSlug,
  siteStatus, publish: publishWithRetry, unpublish, changeSlug,
};
