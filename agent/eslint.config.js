import tseslint from 'typescript-eslint';

export default [
  {
    ignores: [
      'resources/skills/**',
      'node_modules/**',
      'dist/**',
      'skills/**',
      'src/generated/**',
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parserOptions: {
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
      },
    },
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ExportDefaultDeclaration',
          message: 'Use a named export for NestJS source files.',
        },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {prefer: 'type-imports', fixStyle: 'inline-type-imports'},
      ],
      eqeqeq: ['error', 'always'],
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/infrastructure/http/http-client.service.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          globals: [
            {
              name: 'fetch',
              message:
                'Use HttpClientService from infrastructure/http instead of raw global fetch().',
            },
          ],
          checkGlobalObject: true,
        },
      ],
    },
  },
];
