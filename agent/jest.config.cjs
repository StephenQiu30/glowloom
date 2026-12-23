module.exports = {
  maxWorkers: 2,
  testTimeout: 15_000,
  testEnvironment: 'node',
  setupFiles: ['<rootDir>/tests/jest-vm-realm.setup.mjs'],
  extensionsToTreatAsEsm: ['.ts'],
  testMatch: ['<rootDir>/tests/**/*.test.ts'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  transform: {
    '^.+\\.tsx?$': [
      '@swc/jest',
      {
        jsc: {
          parser: {syntax: 'typescript', decorators: true},
          transform: {legacyDecorator: true, decoratorMetadata: true},
          target: 'es2024',
        },
      },
    ],
  },
};
