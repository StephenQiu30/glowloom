import tseslint from 'typescript-eslint';

export default [
  {
    ignores: ['node_modules/**', 'dist/**', 'src/generated/**'],
  },
  ...tseslint.configs.recommended,
  {
    // The imported Yjs kernel uses dynamic document and operation records.
    files: [
      'src/protocol/binary.ts',
      'src/{collaboration,document}/**/*.ts',
      'src/runtime/{admission,candidate,commands,committed-state,conflicts,metadata}.ts',
    ],
    rules: {'@typescript-eslint/no-explicit-any': 'warn'},
  },
];
