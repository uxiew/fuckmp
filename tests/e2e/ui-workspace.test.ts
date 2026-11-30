import { parse as parseSfc } from '@vue/compiler-sfc'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import {
  createWeChatInstance, dispatchWeChatEvent, linkWeChatRelations, loadWeChatRegistration,
  runWeChatLifecycle, setWeChatProperties
} from '../helpers/native-wechat.js'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const ui = join(repo, 'packages/ui')
const showcase = join(repo, 'examples/ui-showcase')
const names = ['button', 'input', 'space', 'checkbox', 'checkbox-group'] as const
const rootsToSkip = new Set(['node_modules', 'dist', '.git'])

async function sourceFiles(root: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory() && !rootsToSkip.has(entry.name)) files.push(...await sourceFiles(path))
    if (entry.isFile() && /\.(?:vue|[cm]?[jt]sx?)$/.test(entry.name)) files.push(path)
  }
  return files
}

function imports(code: string, filename: string): string[] {
  const result: string[] = []
  const ast = ts.createSourceFile(filename, code, ts.ScriptTarget.Latest, true, filename.endsWith('.vue') ? ts.ScriptKind.TS : undefined)
  function visit(node: ts.Node) {
    const source = ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
      ? node.moduleSpecifier
      : ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)
        ? node.moduleReference.expression
        : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
          ? node.argument.literal
          : ts.isCallExpression(node) && (
            node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            ts.isIdentifier(node.expression) && node.expression.text === 'require'
          ) ? node.arguments[0] : undefined
    if (source && ts.isStringLiteralLike(source)) result.push(source.text)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return result
}

const inside = (root: string, path: string) => {
  const rel = relative(root, path)
  return rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel)
}

it('keeps compiler and UI source independent and directs consumers to public SFC exports', async () => {
  const { exports } = JSON.parse(await readFile(join(ui, 'package.json'), 'utf8'))
  expect(exports).toEqual(Object.fromEntries(names.map(name => ['./' + name, './src/' + name + '/Comp.vue'])))
  const violations: string[] = []
  for (const [root, isUi] of [[ui, true], [join(repo, 'src'), false], [join(repo, 'examples'), false]] as const) {
    for (const path of await sourceFiles(root)) {
      const text = await readFile(path, 'utf8')
      const { descriptor } = path.endsWith('.vue') ? parseSfc(text, { filename: path }) : { descriptor: undefined }
      const scripts = descriptor ? [descriptor.script?.content ?? '', descriptor.scriptSetup?.content ?? ''] : [text]
      const sources = scripts.flatMap(script => imports(script, path))
      if (descriptor?.script?.src) sources.push(descriptor.script.src)
      for (const source of sources) {
        const target = source.startsWith('.') || isAbsolute(source) ? resolve(dirname(path), source) : undefined
        const forbidden = isUi
          ? source === 'fuckmp' || source.startsWith('fuckmp/') || source.startsWith('@/') ||
            target !== undefined && !inside(ui, target)
          : target !== undefined && inside(ui, target) || (
            (source === 'fuckmp-ui' || source.startsWith('fuckmp-ui/')) &&
            !Object.hasOwn(exports, './' + source.slice('fuckmp-ui/'.length))
          )
        if (forbidden) violations.push(relative(repo, path) + ': ' + source)
      }
    }
  }
  expect(violations).toEqual([])
})

describe('workspace UI compiled from its package exports', () => {
  let root: string
  let output: string
  const plain = 'pages/space-control'
  const read = (path: string) => readFile(join(output, path), 'utf8')
  const runtime = new Map<string, { exports: unknown }>()
  const normalize = (content: string) => content
    .replace(/^\/\/ 编译时间: .*\n/m, '')
    .replace(/^\/\*# sourceMappingURL=.*?\*\/\s*$/gm, '')
    .replace(/fmp-sfc-[a-f\d]{12}/g, 'fmp-sfc-SCOPE')
    .replace(/data-v-[a-z\d]+/g, 'data-v-SCOPE')
    .replace(/[a-f\d]{16}-comp(?=\W|$)/g, 'PACKAGE-comp')
    .trim()

  async function nativePath(name: Exclude<typeof names[number], 'space'>, page = 'pages/' + name) {
    const { usingComponents } = JSON.parse(await read(page + '.json'))
    const path = usingComponents['n-' + name]
    expect(path).toMatch(/^\.\.\/__fmp_packages\/[a-f\d]+-comp$/)
    return relative(output, resolve(output, dirname(page), path))
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'fmp-ui-'))
    const input = join(root, 'src')
    output = join(root, 'out')
    await cp(join(showcase, 'src'), input, { recursive: true })
    await mkdir(join(root, 'node_modules'))
    await symlink(join(showcase, 'node_modules/fuckmp-ui'), join(root, 'node_modules/fuckmp-ui'), 'junction')
    const original = await readFile(join(input, 'pages/space.vue'), 'utf8')
    await writeFile(join(input, plain + '.vue'), original
      .replace(/<template>[\s\S]*?<\/template>/, template =>
        template.replace(/<NSpace[^>]*>[\s\S]*?<\/NSpace>/g, '<view />'))
      .replace("import NSpace from 'fuckmp-ui/space'\n", ''))
    const compiler = new Vue3MiniprogramCompiler({ input, output, appId: 'test-app-id' })
    vi.useFakeTimers({ toFake: ['Date'] })
    const result = await compiler.compile().finally(() => vi.useRealTimers())
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
  })

  afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }) })

  it.each(names)('matches the %s native output snapshot', async name => {
    const path = name === 'space' ? 'pages/space' : await nativePath(name)
    const snapshot = (await Promise.all(['wxml', 'wxss', 'json', 'js'].map(async ext =>
      '--- ' + ext.toUpperCase() + ' ---\n' + normalize(await read(path + '.' + ext))))).join('\n\n') + '\n'
    await expect(snapshot).toMatchFileSnapshot(join(ui, 'src', name, 'output.snap'))
  })

  it('launches the category index and adds no registration or JS for Space', async () => {
    const { pages } = JSON.parse(await read('app.json'))
    expect(pages[0]).toBe('pages/index/index')
    const index = await read('pages/index/index.wxml')
    for (const name of names) {
      expect(pages).toContain('pages/' + name)
      expect(index).toContain('url="/pages/' + name + '"')
      expect(await read('pages/' + name + '.wxml')).toContain('{{snippet}}')
    }
    const { usingComponents } = JSON.parse(await read('pages/space.json'))
    expect(usingComponents ?? {}).toEqual({})
    expect(await read('pages/space.wxml')).toContain('gap: 12px; justify-content: center;')
    expect(await read('pages/space.js')).toBe(await read(plain + '.js'))
    expect((await readdir(join(output, '__fmp_packages'))).filter(file => file.endsWith('.js'))).toHaveLength(4)
  })

  it('dispatches native button and input events and updates checkbox group selections', async () => {
    const register = async (name: Exclude<typeof names[number], 'space'>) =>
      loadWeChatRegistration(output, await nativePath(name), 'Component', runtime)
    const button = await register('button')
    const event = { type: 'tap' }
    const active = createWeChatInstance(button.options)
    active.handleClick(event)
    expect(active.triggerEvent).toHaveBeenCalledWith('click', event)
    for (const prop of ['disabled', 'loading']) {
      const inactive = createWeChatInstance(button.options, { [prop]: true })
      inactive.handleClick(event)
      expect(inactive.triggerEvent).not.toHaveBeenCalled()
    }

    const input = await register('input')
    const field = createWeChatInstance(input.options, { value: 'first' })
    const inputPage = await loadWeChatRegistration(output, 'pages/input', 'Page', runtime)
    const consumer = createWeChatInstance(inputPage.options)
    runWeChatLifecycle(consumer, 'onLoad')
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'input', { value: 'second' })
    expect(field.triggerEvent).toHaveBeenLastCalledWith('update:value', 'second')
    dispatchWeChatEvent(consumer, inputPage.wxml, 'n-input', 'update:value', 'second')
    expect(consumer.data.search).toBe('second')

    const group = await register('checkbox-group')
    const checkbox = await register('checkbox')
    const owner = createWeChatInstance(group.options, { value: ['vue'] })
    const child = createWeChatInstance(checkbox.options, { value: 'native' })
    runWeChatLifecycle(owner, 'attached')
    runWeChatLifecycle(child, 'attached')
    const unlink = linkWeChatRelations(child, [owner])
    expect(child.data.checked).toBe(false)
    child.onTap()
    expect(owner.triggerEvent).toHaveBeenLastCalledWith('update:value', ['vue', 'native'])
    setWeChatProperties(owner, { value: ['vue', 'native'], disabled: true })
    expect(child.data).toMatchObject({ checked: true, disabled: true })
    owner.triggerEvent.mockClear()
    child.onTap()
    expect(owner.triggerEvent).not.toHaveBeenCalled()
    unlink()
    expect(child.data).toMatchObject({ checked: false, disabled: false })
  })
})
