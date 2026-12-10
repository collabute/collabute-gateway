// Jest bridge for ESM-only 'css-what' (8.x, pinned by a pnpm override for
// GHSA-2xp8-p559-r942, GHSA-4x64-245j-54h4, GHSA-9j36-46c5-8qff). mjml -> juice
// -> cheerio -> cheerio-select/css-select require() it from CommonJS. Node 24
// loads that natively through require(ESM); Jest 29 refuses. Same approach
// as ./ai.cjs: process.getBuiltinModule bypasses Jest and returns Node's real
// createRequire.
//
// css-what is a transitive dependency, so it is not resolvable from the repo
// root. Resolve it from pnpm's hidden hoist directory instead
// (node_modules/.pnpm/node_modules), where every transitive package is linked.
const { createRequire } = process.getBuiltinModule('node:module');
const path = process.getBuiltinModule('node:path');

const hoisted = path.join(
  __dirname,
  '..',
  '..',
  'node_modules',
  '.pnpm',
  'node_modules',
  'noop.js',
);

// Spread: module namespace objects don't survive ts-jest's __importStar
// (for-in skips namespace exotic objects), so copy into a plain object.
module.exports = { ...createRequire(hoisted)('css-what') };
