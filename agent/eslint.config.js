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
