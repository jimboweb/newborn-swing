require('dotenv').config();
const express = require('express');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const passport = require('passport');
const path = require('path');
const pool = require('./db');

require('./config/passport');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1); // needed behind Heroku's proxy
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.urlencoded({ extended: true }));
// Team branch files can be up to 200,000 characters (lib/team/files.js), more
// than the default 100 KB JSON limit; every other route keeps the default.
const jsonDefault = express.json();
const jsonTeam = express.json({ limit: '2mb' });
app.use((req, res, next) => (req.path.startsWith('/team/') ? jsonTeam : jsonDefault)(req, res, next));
app.use(express.static(path.join(__dirname, 'public')));

// Published student sites. Mounted before the session and passport so these
// public pages never read or create a session (see routes/sites.js).
app.use('/site', require('./routes/sites'));
// Public listings data address (routes/listingsData.js): no session either.
app.use('/listings', require('./routes/listingsData'));

app.use(session({
  store: new pgSession({ pool, tableName: 'session' }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 30 * 24 * 60 * 60 * 1000,
    secure: process.env.NODE_ENV === 'production',
    // Not sent with form posts or fetches started by other sites, including
    // sandboxed published student pages under /site/. Top-level links in,
    // such as Google sign-in's return to /auth, still carry it.
    sameSite: 'lax',
  },
}));

app.use(passport.initialize());
app.use(passport.session());

app.use((req, res, next) => {
  res.locals.user = req.user || null;
  next();
});

app.use('/', require('./routes/index'));
app.use('/auth', require('./routes/auth'));
app.use('/problems', require('./routes/problems'));
app.use('/spec', require('./routes/specmode'));
app.use('/open-spec', require('./routes/openspec'));
app.use('/classes', require('./routes/classes'));
app.use('/sequences', require('./routes/sequences'));
app.use('/api', require('./routes/api'));
app.use('/cards', require('./routes/cards'));
app.use('/projects', require('./routes/projects'));
app.use('/projects', require('./routes/publish'));
app.use('/projects', require('./routes/listingForm'));
app.use('/api/progress', require('./routes/progress'));
app.use('/admin/directories', require('./routes/adminListings'));
app.use('/admin/teams', require('./routes/adminTeams'));
app.use('/team', require('./routes/team'));
app.use('/admin', require('./routes/admin'));
app.use('/api/upload', require('./routes/upload'));
app.use('/api/menu', require('./routes/menu'));

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
