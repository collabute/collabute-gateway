// Jest bridge for ESM-only '@ai-sdk/gateway'. See ai.cjs for rationale.
const { createRequire } = process.getBuiltinModule('node:module');

module.exports = { ...createRequire(__filename)('@ai-sdk/gateway') };
