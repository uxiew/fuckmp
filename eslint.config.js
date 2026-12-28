import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import typescript from '@typescript-eslint/eslint-plugin'
import typescriptParser from '@typescript-eslint/parser'
import prettierConfig from 'eslint-config-prettier'

const eslintInternalRequire = createRequire(createRequire(import.meta.url).resolve('eslint/package.json'))
const js = (await import(pathToFileURL(eslintInternalRequire.resolve('@eslint/js')).href)).default

export default [
  js.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parser: typescriptParser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module'
      },
      globals: {
        Buffer: 'readonly',
        NodeJS: 'readonly',
        URL: 'readonly',
        clearInterval: 'readonly',
        clearTimeout: 'readonly',
        console: 'readonly',
        global: 'readonly',
        performance: 'readonly',
        process: 'readonly',
        setInterval: 'readonly',
        setTimeout: 'readonly',
        structuredClone: 'readonly'
      }
    },
    plugins: {
      '@typescript-eslint': typescript
    },
    rules: {
      ...typescript.configs.recommended.rules,
      ...prettierConfig.rules,
      'no-undef': 'off',
      'no-inner-declarations': 'off',
      'no-control-regex': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-restricted-globals': [
        'error',
        { name: '__dirname', message: 'Pure ESM 代码禁止使用 CommonJS __dirname，请改用 import.meta.dirname 或 import.meta.url。' },
        { name: '__filename', message: 'Pure ESM 代码禁止使用 CommonJS __filename，请改用 import.meta.filename 或 import.meta.url。' },
        { name: 'require', message: 'Pure ESM 代码禁止直接调用 CommonJS require()，请使用静态/动态 import 或 node:module createRequire。' }
      ],
      '@typescript-eslint/no-namespace': ['error', { allowDeclarations: true }],
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/ban-types': 'off',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-var-requires': 'error',
      'no-console': 'off',
      'no-debugger': 'warn',
      'prefer-const': 'error',
      'no-var': 'error'
    }
  },
  {
    ignores: [
      'node_modules/',
      'dist/',
      'coverage/',
      'examples/*/dist/',
      'examples/*/node_modules/'
    ]
  }
]
