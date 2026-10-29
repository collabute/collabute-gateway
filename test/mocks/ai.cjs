// Jest bridge for ESM-only 'ai'. With --experimental-vm-modules, Jest gates
// require() of type:module packages behind Node 24.9+ sync vm APIs; Node's
// native require(ESM) (22.12+) handles it instead. jest.mock('ai') still
// intercepts this module path, so specs that mock 'ai' never hit this file.
//
// `require` here is Jest's, so `require('node:module').createRequire` would
// hand back a require that reapplies moduleNameMapper and resolves to this
// very file (an empty module). process.getBuiltinModule bypasses Jest and
// returns Node's real createRequire.
const { createRequire } = process.getBuiltinModule('node:module');

// Spread: module namespace objects don't survive ts-jest's __importStar
// (for-in skips namespace exotic objects), so copy into a plain object.
module.exports = { ...createRequire(__filename)('ai') };
