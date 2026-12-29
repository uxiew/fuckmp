import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

const rootDir = import.meta.dirname

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.{test,spec}.{js,ts}'],
    exclude: ['node_modules', 'dist'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.ts'],
      exclude: [
        'node_modules/',
        'dist/',
        'tests/',
        '**/*.d.ts',
        '**/*.config.*',
        '**/index.ts'
      ],
      thresholds: {
        branches: 80,
        functions: 80,
        lines: 80,
        statements: 80
      }
    },
    testTimeout: 30000,
    hookTimeout: 30000,
    pool: 'forks',
    fileParallelism: true,
    maxWorkers: 4
  },
  resolve: {
    alias: {
      '@': resolve(rootDir, 'src'),
      '@/parser': resolve(rootDir, 'src/parser'),
      '@/transformer': resolve(rootDir, 'src/transformer'),
      '@/generator': resolve(rootDir, 'src/generator'),
      '@/compiler': resolve(rootDir, 'src/compiler'),
      '@/config': resolve(rootDir, 'src/config'),
      '@/cli': resolve(rootDir, 'src/cli'),
      '@/utils': resolve(rootDir, 'src/utils'),
      '@/types': resolve(rootDir, 'src/types')
    }
  }
})
