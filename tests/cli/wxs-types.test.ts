import { mkdtemp, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { prepareBuildWxsTypes } from '@/cli/commands/build-wxs-types.js'
import { createWxsTypesCommand } from '@/cli/commands/wxs-types.js'

let root: string
let source: string
let companion: string
let exitCode: typeof process.exitCode
const generate = () => createWxsTypesCommand().parseAsync([source], { from: 'user' })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wxs-types-'))
  source = join(root, 'fmt.wxs')
  companion = join(root, 'fmt.d.wxs.ts')
  exitCode = process.exitCode
})

afterEach(async () => {
  process.exitCode = exitCode
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

it('generates members and updates the companion when static exports change', async () => {
  await writeFile(source, 'function amount(n) { return n; }\nmodule.exports = { amount: amount, "digits": 2 };')
  await generate()
  const original = await readFile(companion, 'utf8')
  expect(original).toContain('"amount": (...args: any[]) => any;')
  expect(original).toContain('"digits": number;')
  expect(original).toContain('export default wxs')

  await writeFile(source, "module['exports'] = { label: '余额' };")
  await generate()
  const updated = await readFile(companion, 'utf8')
  expect(updated).toContain('"label": string;')
  expect(updated).not.toContain('amount')
})

it('generates declarations for unconditional named member assignments', async () => {
  await writeFile(source, "function amount(n) { return n; }\nmodule.exports.amount = amount;\nmodule['exports']['digits'] = 2;")
  await generate()
  const output = await readFile(companion, 'utf8')
  expect(output).toContain('"amount": (...args: any[]) => any;')
  expect(output).toContain('"digits": number;')
  await writeFile(source, "module.exports.digits = 'two';")
  await createWxsTypesCommand().parseAsync(['--check', source], { from: 'user' })
  expect(process.exitCode).toBe(1)
  expect(await readFile(companion, 'utf8')).toBe(output)
})

it.each([
  "module.exports = require('./dep.wxs');",
  'module.exports = { amount: function (n) { return n; } }; module.exports.extra = 2;',
  'module.exports = { amount: function (n) { return n; } }; exports.extra = 2;',
  'var module = {}; module.exports = { digits: 2 };',
  'module.exports.digits = 2; if (true) module.exports.extra = 2;',
  'module.exports.digits = 2; var alias = module.exports; alias.extra = 2;'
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
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  await generate()
  expect(error).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.stringContaining('不会覆盖手写的声明文件'))
  expect(process.exitCode).toBe(1)
  expect(await readFile(companion, 'utf8')).toBe(custom)
})

it('reports syntax errors with file and line, then continues to later files', async () => {
  const invalid = join(root, 'invalid.wxs')
  await writeFile(invalid, '\nmodule.exports = {')
  await writeFile(source, 'module.exports = { digits: 2 };')
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  await createWxsTypesCommand().parseAsync([invalid, source], { from: 'user' })
  expect(error).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.stringContaining(`${invalid}:2:`))
  expect(process.exitCode).toBe(1)
  expect(await readFile(companion, 'utf8')).toContain('"digits": number;')
})

it('checks for stale types without modifying the declaration', async () => {
  await writeFile(source, 'module.exports = { digits: 2 };')
  await generate()
  const original = await readFile(companion, 'utf8')
  await writeFile(source, "module.exports = { label: '余额' };")
  const check = () => createWxsTypesCommand().parseAsync(['--check', source], { from: 'user' })
  await check()
  expect(process.exitCode).toBe(1)
  expect(await readFile(companion, 'utf8')).toBe(original)
  await generate()
  process.exitCode = exitCode
  await check()
  expect(process.exitCode).toBe(exitCode)
})

it('prepares declarations for build and refreshes them on WXS changes and deletions', async () => {
  const dest = join(root, 'dist')
  await writeFile(source, 'module.exports = { digits: 2 };')
  await prepareBuildWxsTypes(root, dest, false)
  expect(await readFile(companion, 'utf8')).toContain('"digits": number;')
  const before = await stat(companion)
  const watcher = await prepareBuildWxsTypes(root, dest, true)
  expect(watcher).toBeDefined()
  try {
    await new Promise<void>(resolve => watcher!.once('ready', resolve))
    expect((await stat(companion)).mtimeMs).toBe(before.mtimeMs)
    await writeFile(source, "module.exports = { label: '余额' };")
    await vi.waitFor(async () => expect(await readFile(companion, 'utf8')).toContain('"label": string;'))
    await unlink(source)
    await vi.waitFor(async () => expect(await readFile(companion, 'utf8').catch(() => undefined)).toBeUndefined())
  } finally {
    await watcher?.close()
  }
})
