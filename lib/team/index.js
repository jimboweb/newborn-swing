// Team projects core (briefs/newborn-swing-brief-milestone-3-team-core.md).
// Server-side only, separate from routes, so later milestones and tests can
// call it directly.
module.exports = {
  ...require('./files'),
  ...require('./store'),
  ...require('./diff'),
  ...require('./merge'),
  ...require('./setup'),
  ...require('./branch'),
  ...require('./review'),
  ...require('./pull'),
  ...require('./tasks'),
  ...require('./undo'),
  ...require('./view'),
};
