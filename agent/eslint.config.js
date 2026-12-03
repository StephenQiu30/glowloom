import tseslint from 'typescript-eslint';

export default [
  { ignores: ['.agents/skills/**', 'node_modules/**', 'dist/**', 'skills/**'] },
  ...tseslint.configs.recommended,
];
