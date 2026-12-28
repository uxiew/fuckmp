import { parse as parseSfc } from '@vue/compiler-sfc'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import {
  createWeChatInstance, dispatchWeChatEvent, flushWeChatWatchers, linkWeChatRelations, loadWeChatRegistration,
  runWeChatLifecycle, setWeChatProperties
} from '../helpers/native-wechat.js'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const ui = join(repo, 'packages/ui')
const showcase = join(repo, 'examples/ui-showcase')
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
  const directories = (await readdir(join(ui, 'src'), { withFileTypes: true })).filter(entry => entry.isDirectory())
  expect(exports).toEqual({
    './package.json': './package.json',
    ...Object.fromEntries(directories.flatMap(({ name }) => [
      ['./' + name, './src/' + name + '/Comp.vue'],
      ['./' + name + '/types', { types: './src/' + name + '/types.ts' }]
    ]))
  })
  const violations: string[] = []
  for (const [root, isUi] of [[join(ui, 'src'), true], [join(repo, 'src'), false], [join(repo, 'examples'), false]] as const) {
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
  let input: string
  let output: string
  const read = (path: string) => readFile(join(output, path), 'utf8')
  const runtime = new Map<string, { exports: unknown }>()

  async function nativePath(name: string, page = 'pages/' + name) {
    const { usingComponents } = JSON.parse(await read(page + '.json'))
    const path = usingComponents['n-' + name]
    expect(path).toMatch(/^\.\.\/__fmp_packages\/[a-f\d]+-comp$/)
    return relative(output, resolve(output, dirname(page), path))
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'fmp-ui-'))
    input = join(root, 'src')
    output = join(root, 'out')
    await cp(join(showcase, 'src'), input, { recursive: true })
    await mkdir(join(root, 'node_modules'))
    await symlink(ui, join(root, 'node_modules/fuckmp-ui'), 'junction')
    const compiler = new Vue3MiniprogramCompiler({ input, output, appId: 'test-app-id' })
    vi.useFakeTimers({ toFake: ['Date'] })
    const result = await compiler.compile().finally(() => vi.useRealTimers())
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
  })

  afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }) })

  it('links the WXS showcase and lowers both inline layers and their native event bindings', async () => {
    const page = 'pages/wxs/index'
    expect(JSON.parse(await read('app.json')).pages).toContain(page)
    expect(await read('pages/index/index.wxml')).toContain(`url="/${page}"`)
    const { usingComponents, navigationBarTitleText } = JSON.parse(await read(page + '.json'))
    expect(navigationBarTitleText).toBe('WXS 视图层交互')
    expect(usingComponents ?? {}).toEqual({})

    const wxml = await read(page + '.wxml')
    expect(wxml).toContain('fmt.amount(cents)')
    expect(wxml).toContain('fmt_2.amount((cents))')
    expect(wxml).toContain('fmt_3.amount(((cents)))')
    expect(wxml).toContain('bindtap="{{fmt_3.tap}}"')
    expect(wxml).toContain('catchtouchmove="{{fmt_3.move}}"')
    expect(wxml).toContain('change:prop="{{fmt_3.change}}" prop="{{((cents))}}"')

    const pageRuntime = await loadWeChatRegistration(output, page, 'Page', runtime)
    const instance = createWeChatInstance(pageRuntime.options)
    runWeChatLifecycle(instance, 'onLoad')
    instance.addYuan()
    expect(instance.data.cents).toBe(1334)
    instance.onWxsTap()
    instance.onWxsChange('¥12.34 → ¥13.34')
    expect(instance.data).toMatchObject({ tapStatus: 'WXS 已通知页面', changeStatus: '¥12.34 → ¥13.34' })
    runWeChatLifecycle(instance, 'onUnload')
  })

  it('clears a nonempty enabled Input through its native button and writes back to the parent', async () => {
    const input = await loadWeChatRegistration(output, await nativePath('input'), 'Component', runtime)
    const inputPage = await loadWeChatRegistration(output, 'pages/input', 'Page', runtime)
    const consumer = createWeChatInstance(inputPage.options)
    runWeChatLifecycle(consumer, 'onLoad')

    expect(input.wxml).toMatch(/<button wx:if="{{showClear}}"[^>]*catch:tap="clear"/)
    expect(input.wxml).toContain('focus="{{focusRequested && !disabled}}"')
    expect(inputPage.wxml).toContain('clearable="{{true}}"')
    const field = createWeChatInstance(input.options, { value: consumer.data.search, clearable: true })
    runWeChatLifecycle(field, 'attached')
    expect(field.data.showClear).toBe(false)
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'focus')
    expect(field.data.showClear).toBe(true)
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'blur')
    expect(field.data).toMatchObject({ showClear: false, focusRequested: false })

    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'focus')
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input-clear', 'touchstart')
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'blur')
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input-clear', 'touchcancel')
    expect(field.data.showClear).toBe(false)

    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'focus')
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input-clear', 'touchstart')
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'blur')
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input-clear', 'touchend')
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input-clear', 'tap')
    await flushWeChatWatchers()
    expect(field.triggerEvent.mock.calls.map(([name]) => name)).toEqual(['update:value', 'clear'])
    expect(field.triggerEvent.mock.calls[0]).toEqual(['update:value', ''])
    dispatchWeChatEvent(consumer, inputPage.wxml, 'n-input', 'update:value', '')
    dispatchWeChatEvent(consumer, inputPage.wxml, 'n-input', 'clear')
    expect(consumer.data).toMatchObject({ search: '', clearCount: 1 })
    expect(field.data).toMatchObject({ value: '', showClear: false, focusRequested: true })

    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'focus')
    expect(field.data.focused).toBe(true)
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'blur')
    expect(field.data).toMatchObject({ focused: false, focusRequested: false })

    for (const props of [{ value: 'locked', disabled: true }, { value: 'locked', clearable: false }, { value: '' }]) {
      const inactive = createWeChatInstance(input.options, { clearable: true, ...props })
      runWeChatLifecycle(inactive, 'attached')
      expect(inactive.data.showClear).toBe(false)
      dispatchWeChatEvent(inactive, input.wxml, '.fmp-ui-input-clear', 'tap')
      expect(inactive.triggerEvent).not.toHaveBeenCalled()
      expect(inactive.data.focusRequested).toBe(false)
    }
    runWeChatLifecycle(consumer, 'onUnload')
  })

  it('dispatches native button and input events and updates checkbox group selections', async () => {
    const register = async (name: string) =>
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
    const buttonPage = await read('pages/button.wxml')
    for (const attr of ['round', 'disabled', 'loading', 'user-select']) expect(buttonPage).toContain(attr + '="{{true}}"')
    expect(await read(await nativePath('button') + '.wxss')).toMatch(/var\(--fmp-ui-primary-color,\s*#18a058\)/)
    for (const name of ['progress', 'input', 'alert', 'card', 'tabs', 'empty']) {
      const wxss = await read(await nativePath(name) + '.wxss')
      expect(wxss).toMatch(/:host\s*\{\s*display:\s*block;\s*width:\s*100%;\s*\}/)
      expect(wxss).not.toMatch(/\.fmp-scope-[a-z0-9]+:host|:host\.fmp-scope-[a-z0-9]+|\[data-v-/)
    }

    const input = await register('input')
    const field = createWeChatInstance(input.options, { value: 'first' })
    runWeChatLifecycle(field, 'attached')
    expect(field.data.focused).toBe(false)
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'focus')
    expect(field.data.focused).toBe(true)
    const inputPage = await loadWeChatRegistration(output, 'pages/input', 'Page', runtime)
    const consumer = createWeChatInstance(inputPage.options)
    runWeChatLifecycle(consumer, 'onLoad')
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'input', { value: 'second' })
    expect(field.triggerEvent).toHaveBeenLastCalledWith('update:value', 'second')
    dispatchWeChatEvent(consumer, inputPage.wxml, 'n-input', 'update:value', 'second')
    expect(consumer.data.search).toBe('second')
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'blur')
    expect(field.data.focused).toBe(false)
    setWeChatProperties(field, { disabled: true })
    dispatchWeChatEvent(field, input.wxml, '.fmp-ui-input', 'focus')
    expect(field.data.focused).toBe(false)

    const group = await register('checkbox-group')
    const checkbox = await register('checkbox')
    const owner = createWeChatInstance(group.options, { value: ['vue'] })
    expect(checkbox.options.properties.value.type).toBeNull()
    const child = createWeChatInstance(checkbox.options, { value: false })
    runWeChatLifecycle(owner, 'attached')
    runWeChatLifecycle(child, 'attached')
    const unlink = linkWeChatRelations(child, [owner])
    expect(child.data.isChecked).toBe(false)
    child.onTap()
    expect(owner.triggerEvent).toHaveBeenLastCalledWith('update:value', ['vue', false])
    setWeChatProperties(owner, { value: ['vue', false], disabled: true })
    expect(child.data).toMatchObject({ isChecked: true, isDisabled: true })
    owner.triggerEvent.mockClear()
    child.onTap()
    expect(owner.triggerEvent).not.toHaveBeenCalled()
    unlink()
    expect(child.data).toMatchObject({ isChecked: false, isDisabled: false })

    const solo = createWeChatInstance(checkbox.options)
    runWeChatLifecycle(solo, 'attached')
    solo.onTap()
    expect(solo.triggerEvent).toHaveBeenLastCalledWith('update:checked', true)
    expect(solo.data.isChecked).toBe(true)

    const checkboxPage = await loadWeChatRegistration(output, 'pages/checkbox', 'Page', runtime)
    const groupPage = await loadWeChatRegistration(output, 'pages/checkbox-group', 'Page', runtime)
    for (const page of [checkboxPage, groupPage]) {
      expect(page.js).toContain('_reactiveVariables')
      expect(page.options).not.toHaveProperty('_reactiveVariables')
      expect(page.options.data).not.toHaveProperty('_reactiveVariables')
    }
    const checkboxConsumer = createWeChatInstance(checkboxPage.options)
    runWeChatLifecycle(checkboxConsumer, 'onLoad')
    dispatchWeChatEvent(checkboxConsumer, checkboxPage.wxml, 'n-checkbox', 'update:checked', true)
    expect(checkboxConsumer.data.checked).toBe(true)
    expect(checkboxConsumer.data.summary).toBe('locked')
    runWeChatLifecycle(checkboxConsumer, 'onUnload')

    const groupConsumer = createWeChatInstance(groupPage.options)
    runWeChatLifecycle(groupConsumer, 'onLoad')
    groupConsumer.selectAll()
    expect(groupConsumer.data).toMatchObject({ selected: ['vue', 'native'], summary: 'vue、native' })
    groupConsumer.reset()
    expect(groupConsumer.data).toMatchObject({ selected: ['vue'], summary: 'vue' })
    runWeChatLifecycle(groupConsumer, 'onUnload')
  })

  it('warns on unsupported literal enum values and names unsupported inline attrs', async () => {
    const compiler = new Vue3MiniprogramCompiler({ input, output, appId: 'test-app-id' })
    await writeFile(join(input, 'pages/enum-probe.vue'), `<template>
  <NButton type="danger" :size="'huge'" />
  <NSpace size="huge" />
</template>
<script setup lang="ts">
import NButton from 'fuckmp-ui/button'
import NSpace from 'fuckmp-ui/space'
</script>`)
    const result = await compiler.compile()
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([
      expect.objectContaining({ line: 2, message: expect.stringContaining('type 不支持 "danger"') }),
      expect.objectContaining({ line: 2, message: expect.stringContaining('size 不支持 "huge"') }),
      expect.objectContaining({ line: 3, message: expect.stringContaining('size 不支持 "huge"') })
    ])
    await writeFile(join(input, 'pages/inline-attr-probe.vue'), `<template><NSpace unsupported="x" /></template>
<script setup lang="ts">import NSpace from 'fuckmp-ui/space'</script>`)
    const invalid = await compiler.compile()
    expect(invalid.errors).toEqual([expect.objectContaining({
      message: expect.stringContaining('unsupported attribute or slot: unsupported="x"')
    })])
  })

  it('keeps Space demo labels on one line without disabling wrapping in Space', async () => {
    expect(await read('app.wxss')).toMatch(/\.demo-tile\s*\{[^}]*flex-shrink:\s*0;\s*white-space:\s*nowrap;/)
    const space = await read('pages/space.wxml')
    expect(space).toContain('flex-wrap: wrap; flex-direction: row; width: 140px')
    expect(space).toContain('flex-wrap: nowrap; flex-direction: row; width: 140px')
  })
})
