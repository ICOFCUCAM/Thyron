// Reliability tests (M11; specification 13 §5 and §6, NFR-RL-*). A
// standalone jest project, run from the repository root:
//   npx jest -c tests/reliability/jest.config.js --runInBand
// It uses the root's jest and ts-jest and the core-api integration harness,
// so no package or root script changes. See README.md.
const path = require('node:path');

module.exports = {
  displayName: 'reliability',
  rootDir: __dirname,
  roots: ['<rootDir>'],
  testMatch: ['<rootDir>/**/*.test.ts'],
  testEnvironment: 'node',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: path.join(__dirname, 'tsconfig.json') }] },
  moduleNameMapper: {
    '^@thyron/(observability|audit-sdk)$': path.join(__dirname, '../../packages/$1/src'),
  },
  testTimeout: 120000,
};
