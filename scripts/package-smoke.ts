#!/usr/bin/env tsx

/**
 * npm 包真实安装 opt-in smoke。
 *
 * 默认跳过；只有显式设置 `FUCKMP_PACKAGE_SMOKE=1` 才会 build、pack 并在临时项目中安装 tarball。
 */

import { spawn as spawnChildProcess } from 'node:child_process'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const SKIP_REASON = 'set FUCKMP_PACKAGE_SMOKE=1 to run package install smoke'

interface CommandResult {
  stdout: string
  stderr: string
}

interface PackFileEntry {
  path: string
}

interface PackResult {
  filename: string
  files: PackFileEntry[]
}

type PackageSmokeResult =
  | { status: 'skipped'; reason: string }
  | { status: 'passed' }

/** 运行 npm 包真实安装 smoke。 */
export async function runPackageSmoke(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): Promise<PackageSmokeResult> {
  if (env.FUCKMP_PACKAGE_SMOKE !== '1') {
    return { status: 'skipped', reason: SKIP_REASON }
  }

  await runCommand('pnpm', ['build'], cwd)

  const packageRoot = await mkdtemp(join(tmpdir(), 'fuckmp-package-smoke-'))
  try {
    const pack = await packProject(cwd, packageRoot)
    const tarballPath = join(packageRoot, pack.filename)
    assertPackFiles(pack.files.map(file => file.path))
    const ui = await packProject(join(cwd, 'tests/fixtures/fuckmp-ui'), packageRoot)
    await writeConsumerPackageJson(packageRoot)
    await runCommand('npm', ['install', '--silent', '--no-audit', '--no-fund', tarballPath, join(packageRoot, ui.filename), 'vue@3.5.35'], packageRoot)
    await verifyPublicApi(packageRoot)
    await verifyCliBins(packageRoot)
    await verifyCliBuild(cwd, packageRoot)
    await verifyInstalledSfcBuild(packageRoot)
    await verifyInstalledWxsTypes(cwd, packageRoot)
  } finally {
    await rm(packageRoot, { recursive: true, force: true })
  }

  return { status: 'passed' }
}

async function verifyInstalledWxsTypes(cwd: string, packageRoot: string): Promise<void> {
  await Promise.all([
    writeFile(join(packageRoot, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, allowArbitraryExtensions: true
      },
      include: ['src/env.d.ts', 'types-probe.ts', 'TypesProbe.vue']
    })),
    writeFile(join(packageRoot, 'src/env.d.ts'), '/// <reference types="fuckmp/wxs" />\n'),
    writeFile(join(packageRoot, 'tsconfig.typed-shim.json'), JSON.stringify({
      extends: './tsconfig.json',
      compilerOptions: { skipLibCheck: true },
      include: ['typed-probe.ts', 'wxs-shim.d.ts']
    })),
    writeFile(join(packageRoot, 'typed-probe.ts'), `import { createCompiler } from 'fuckmp'
import fmt from './fmt.wxs'
void createCompiler
const formatted: string = fmt.number(12)
// @ts-expect-error: importing the compiler must not erase the user's WXS types
fmt.missingMember(12)`),
    writeFile(join(packageRoot, 'wxs-shim.d.ts'), "declare module '*.wxs' { const fmt: { number(n: number): string }; export default fmt }"),
    writeFile(join(packageRoot, 'fmt.wxs'), 'module.exports = { number: function (n) { return n + 1; } };'),
    writeFile(join(packageRoot, 'types-probe.ts'), "import fmt from './fmt.wxs'\nconst n: number = fmt.number(12)"),
    writeFile(join(packageRoot, 'TypesProbe.vue'), `<script setup lang="ts">
import fmt from './fmt.wxs'
</script>
<template>{{ fmt.number(12) }}</template>`)
  ])
  await runCommand(join(cwd, 'node_modules/.bin/tsc'), ['--noEmit'], packageRoot)
  await runCommand(join(cwd, 'node_modules/.bin/vue-tsc'), ['--noEmit'], packageRoot)
  await runCommand(join(cwd, 'node_modules/.bin/tsc'), ['--noEmit', '-p', 'tsconfig.typed-shim.json'], packageRoot)
  console.log('✅ .wxs 类型：已安装包的 tsc 和 vue-tsc 均通过（无 shim）')
  console.log('✅ .wxs 自定义类型：导入 fuckmp 根入口后仍检查模块成员')

  await writeFile(join(packageRoot, 'amount.wxs'), 'function amount(n) { return n + 1; }\nmodule.exports = { amount: amount };')
  await runCommand(join(packageRoot, 'node_modules/.bin/fuckmp'), ['wxs-types', 'amount.wxs'], packageRoot)
  await Promise.all([
    writeFile(join(packageRoot, 'types-probe.ts'), `import fmt from './amount.wxs'
import fallback from './fmt.wxs'
const n: number = fallback.number(12)
fmt.amount(n)
// @ts-expect-error: generated types reject an unknown export
fmt.amonut(n)`),
    writeFile(join(packageRoot, 'TypesProbe.vue'), `<script setup lang="ts">
import { defineComponent } from 'vue'
import fmt from './amount.wxs'
const T = defineComponent({ props: { title: String } })
</script>
<template>
  <T v-if="fmt.amount(12) > 1" :title="fmt.amount(12)" />
</template>`)
  ])
  await runCommand(join(cwd, 'node_modules/.bin/tsc'), ['--noEmit'], packageRoot)
  const vueTsc = join(cwd, 'node_modules/.bin/vue-tsc')
  await runCommand(vueTsc, ['--noEmit'], packageRoot)
  const probe = join(packageRoot, 'TypesProbe.vue')
  await writeFile(probe, (await readFile(probe, 'utf8')).replace('fmt.amount(12)', 'fmt.amonut(12)'))
  const typoDiagnostic = await runCommand(vueTsc, ['--noEmit'], packageRoot).then(
    () => '',
    (error: Error) => error.message
  )
  if (!/TypesProbe\.vue\(\d+,\d+\): error TS2551: Property 'amonut' does not exist/.test(typoDiagnostic)) {
    throw new Error(`vue-tsc did not diagnose the WXS member typo: ${typoDiagnostic}`)
  }
  console.log('✅ .wxs 生成类型：tsc 和 vue-tsc 均拒绝拼错的成员')
}

async function verifyInstalledSfcBuild(packageRoot: string): Promise<void> {
  await writeFile(join(packageRoot, 'src/pages/package-ui.vue'), `
<template><NSpace><NButton>Installed SFC</NButton></NSpace></template>
<script setup lang="ts">import { NButton, NSpace } from 'fuckmp-ui'</script>`)
  await runCommand(join(packageRoot, 'node_modules/.bin/fuckmp'), [
    'build', '--input', 'src', '--output', 'dist', '--app-id', 'touristappid'
  ], packageRoot)
  const output = join(packageRoot, 'dist')
  const page = JSON.parse(await readFile(join(output, 'pages/package-ui.json'), 'utf8'))
  const button = page.usingComponents?.['n-button']
  if (typeof button !== 'string' || !button.startsWith('../__fmp_packages/') || page.usingComponents?.['n-space']) {
    throw new Error('installed CLI did not resolve and inline the expected package SFCs')
  }
  const js = await readFile(resolve(output, 'pages', button + '.js'), 'utf8')
  const wxml = await readFile(join(output, 'pages/package-ui.wxml'), 'utf8')
  const wxss = await readFile(join(output, 'pages/package-ui.wxss'), 'utf8')
  if (!js.includes('Component(') || !wxml.includes('<n-button') || !wxml.includes('Installed SFC') ||
    !wxss.includes('.n-space.fmp-sfc-') || wxml.includes('<n-space')) {
    throw new Error('installed CLI did not generate native package SFC WXML/WXSS/JS')
  }
}

async function packProject(cwd: string, destination: string): Promise<PackResult> {
  const result = await runCommand('npm', ['pack', '--json', '--pack-destination', destination], cwd)
  const packs = JSON.parse(result.stdout) as PackResult[]
  const pack = packs[0]
  if (!pack) {
    throw new Error('npm pack did not produce a package')
  }

  return pack
}

function assertPackFiles(files: string[]): void {
  for (const expectedFile of [
    'LICENSE',
    'README.md',
    'package.json',
    'dist/index.js',
    'dist/index.d.ts',
    'wxs.d.ts',
    'dist/cli/index.js'
  ]) {
    if (!files.includes(expectedFile)) {
      throw new Error(`package tarball missing ${expectedFile}`)
    }
  }

  if (files.some(file => file.startsWith('templates/'))) {
    throw new Error('package tarball should not include missing templates directory')
  }

  const unexpectedDistNested = files.filter(file => {
    if (!file.startsWith('dist/')) return false
    const rest = file.slice('dist/'.length)
    return rest.includes('/') && !rest.startsWith('cli/')
  })
  if (unexpectedDistNested.length > 0) {
    throw new Error(`package tarball contains unexpected nested dist artifacts: ${unexpectedDistNested.join(', ')}`)
  }
}

async function writeConsumerPackageJson(packageRoot: string): Promise<void> {
  await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
    name: 'fuckmp-package-smoke-consumer',
    private: true,
    type: 'module'
  }, null, 2))
}

async function verifyPublicApi(packageRoot: string): Promise<void> {
  await runCommand('node', [
    '--input-type=module',
    '-e',
    [
      'const mod = await import("fuckmp");',
      'if (!mod.FuckMPCompiler || !mod.Vue3MiniprogramCompiler || !mod.createCompiler || !mod.defineConfig) throw new Error("missing public exports");',
      'const compiler = new mod.FuckMPCompiler({ input: "src", output: "dist", appId: "test-app-id" });',
      'if (compiler.constructor.name !== "Vue3MiniprogramCompiler") throw new Error("unexpected compiler constructor");'
    ].join(' ')
  ], packageRoot)
}

async function verifyCliBins(packageRoot: string): Promise<void> {
  const { version: expectedVersion } = JSON.parse(
    await readFile(join(packageRoot, 'node_modules/fuckmp/package.json'), 'utf8')
  ) as { version: string }
  for (const binName of ['fuckmp', 'fmp']) {
    const bin = join(packageRoot, 'node_modules/.bin', binName)
    for (const { args, expected } of [
      { args: ['--help'], expected: 'Usage: fuckmp [options] [command]' },
      { args: ['-h'], expected: 'Usage: fuckmp [options] [command]' },
      { args: ['help'], expected: 'Usage: fuckmp [options] [command]' },
      { args: ['build', '--help'], expected: 'Usage: fuckmp build [options]' },
      { args: ['--version'], expected: expectedVersion }
    ]) {
      const { stdout, stderr } = await runCommand(bin, args, packageRoot)
      if (!stdout.includes(expected) || stderr.trim() || /CommanderError|命令执行失败/.test(stdout)) {
        throw new Error(`${binName} ${args.join(' ')} produced unexpected output:\n${stdout}${stderr}`)
      }
    }
  }
}

async function verifyCliBuild(cwd: string, packageRoot: string): Promise<void> {
  await cp(join(cwd, 'examples/community-pickup'), join(packageRoot, 'src'), { recursive: true })
  await runCommand(join(packageRoot, 'node_modules/.bin/fuckmp'), [
    'build', '--input', 'src', '--output', 'dist', '--app-id', 'touristappid'
  ], packageRoot)

  const readOutput = (file: string) => readFile(join(packageRoot, 'dist', file), 'utf8')
  const app = JSON.parse(await readOutput('app.json'))
  if (JSON.stringify(app.pages) !== JSON.stringify(['pages/booking', 'pages/pickup-info'])) {
    throw new Error('installed CLI did not generate the community pickup routes')
  }
  const booking = JSON.parse(await readOutput('pages/booking.json'))
  if (booking.usingComponents?.['pickup-offer'] !== '../components/PickupOffer') {
    throw new Error('installed CLI did not link the pickup offer component')
  }
  for (const [file, marker] of [
    ['app.js', 'App('],
    ['pages/booking.js', 'Page('],
    ['pages/booking.js', 'this.reserveOffer(event.detail)'],
    ['pages/pickup-info.wxml', 'open-type="navigateBack"'],
    ['pages/booking.wxml', 'bind:reserve="_fmpUiEvent'],
    ['pages/booking.wxss', '.pickup-page.fmp-scope-'],
    ['components/PickupOffer.js', 'Component(']
  ] as const) {
    if (!(await readOutput(file)).includes(marker)) {
      throw new Error(`installed CLI generated unexpected output: ${file}`)
    }
  }
}

function runCommand(command: string, args: string[], cwd: string): Promise<CommandResult> {
  return new Promise((resolveCommand, reject) => {
    const child = spawnChildProcess(command, args, {
      cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.on('error', reject)
    child.on('close', code => {
      if (code === 0) {
        resolveCommand({ stdout, stderr })
        return
      }

      reject(new Error([
        `${basename(command)} ${args.join(' ')} failed with code ${code}`,
        stdout,
        stderr
      ].filter(Boolean).join('\n')))
    })
  })
}

async function main(): Promise<void> {
  const result = await runPackageSmoke()

  if (result.status === 'skipped') {
    console.log(`⏭️  跳过 npm 包真实安装 smoke：${result.reason}`)
    return
  }

  console.log('✅ npm 包真实安装 smoke 通过')
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(async error => {
    console.error('❌ npm 包真实安装 smoke 执行失败:', error)
    try {
      const maybePackJson = await readFile(resolve(process.cwd(), 'package.json'), 'utf8')
      console.error(`当前 package.json 长度: ${maybePackJson.length}`)
    } catch {
      // 忽略附加诊断失败。
    }
    process.exit(1)
  })
}
