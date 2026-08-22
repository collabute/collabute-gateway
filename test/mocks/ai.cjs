// Jest bridge for ESM-only 'ai'. With --experimental-vm-modules, Jest gates
// require() of type:module packages behind Node 24.9+ sync vm APIs; Node's
// native require(ESM) (22.12+) handles it instead. jest.mock('ai') still
// intercepts this module path, so specs that mock 'ai' never hit this file.
const { createRequire } = require('node:module');

const ns = createRequire(__filename)('ai');
console.log('[shim] ns keys:', Object.keys(ns).length, 'createGateway:', typeof ns.createGateway);
// Spread: module namespace objects don't survive ts-jest's __importStar
// (for-in skips namespace exotic objects), so copy into a plain object.
module.exports = { ...ns };
console.log('[shim] exports keys:', Object.keys(module.exports).length);
