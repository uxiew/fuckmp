import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createWxsTypesCommand } from '@/cli/commands/wxs-types.js'

let root: string
let source: string
let companion: string
const generate = () => createWxsTypesCommand().parseAsync([source], { from: 'user' })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wxs-types-'))
  source = join(root, 'fmt.wxs')
  companion = join(root, 'fmt.d.wxs.ts')
})

afterEach(async () => rm(root, { recursive: true, force: true }))

it('generates members and updates the companion when static exports change', async () => {
  await writeFile(source, 'function amount(n) { return n; }\nmodule.exports = { amount: amount, "digits": 2 };')
  await generate()
  const original = await readFile(companion, 'utf8')
  expect(original).toContain('"amount": (...args: unknown[]) => unknown;')
  expect(original).toContain('"digits": number;')
  expect(original).toContain('export default wxs')

  await writeFile(source, "module['exports'] = { label: '余额' };")
  await generate()
  const updated = await readFile(companion, 'utf8')
  expect(updated).toContain('"label": string;')
  expect(updated).not.toContain('amount')
})

it.each([
  "module.exports = require('./dep.wxs');",
  'module.exports = { amount: function (n) { return n; } }; module.exports.extra = 2;',
  'module.exports = { amount: function (n) { return n; } }; exports.extra = 2;',
  'var module = {}; module.exports = { digits: 2 };'
])('falls back and removes a stale generated declaration for %s', async code => {
  await writeFile(source, 'module.exports = { digits: 2 };')
  await generate()
  await writeFile(source, code)
  await generate()
  await expect(readFile(companion, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('does not overwrite a hand-written companion', async () => {
  const custom = 'declare const fmt: { amount(n: number): string }; export default fmt;'
  await writeFile(companion, custom)
  await writeFile(source, 'module.exports = { digits: 2 };')
  await expect(generate()).rejects.toThrow('不会覆盖手写的声明文件')
  expect(await readFile(companion, 'utf8')).toBe(custom)
})
