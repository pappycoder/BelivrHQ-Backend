import type { Config } from 'jest';

const config: Config = {
  preset: 'ts-jest',
  // Config, BullMQ 12 and PDFKit's Fontkit 3 ship ESM; compile them for Jest's CJS runtime.
  transform: {
    '^.+/node_modules/unicode-properties/binaryTrie\\.node\\.js$':
      '<rootDir>/test/fontkit-node-transformer.cjs',
    '^.+\\.[tj]s$': ['ts-jest', { tsconfig: { allowJs: true } }],
  },
  transformIgnorePatterns: [
    '/node_modules/(?!@nestjs/(?:config|bullmq|bull-shared)/|(?:fontkit|unicode-properties|unicode-trie|linebreak|png-js|dfa)/)',
  ],
  testEnvironment: 'node',
  roots: ['<rootDir>/src', '<rootDir>/test'],
  testMatch: ['**/*.spec.ts'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/main.ts',
    '!src/**/*.module.ts',
    '!src/**/index.ts',
    '!src/config/env.validation.ts',
  ],
  coverageDirectory: 'coverage',
  coverageThreshold: {
    global: {
      branches: 80,
      functions: 80,
      lines: 80,
      statements: 80,
    },
  },
  clearMocks: true,
  restoreMocks: true,
};

export default config;
