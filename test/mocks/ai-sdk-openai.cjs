// Jest bridge for ESM-only '@ai-sdk/openai'. See ai.cjs for rationale.
const { createRequire } = process.getBuiltinModule('node:module');

module.exports = { ...createRequire(__filename)('@ai-sdk/openai') };
