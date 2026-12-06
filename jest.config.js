/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    testMatch: ['<rootDir>/src/test/**/*.test.ts'],
    setupFilesAfterEnv: ['<rootDir>/src/test/legacyTestSetup.cjs']
};
