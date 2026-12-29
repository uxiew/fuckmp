/**
 * Naive UI 风格的 group ↔ item 组件：跨插槽 provide/inject 走微信原生 relations，
 * 以及 defineModel 具名模型（v-model:value / v-model:checked）的端到端契约。
 */

import { afterEach, describe, expect, it } from 'vitest'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import {
  createWeChatInstance,
  dispatchWeChatEvent,
  flushWeChatWatchers,
  linkWeChatRelations,
  loadWeChatRegistration,
  runWeChatLifecycle,
  setWeChatProperties
} from '../helpers/native-wechat.js'

const fixtures = join(import.meta.dirname, '../fixtures/naive-group')
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function compileFixtures() {
  const root = await mkdtemp(join(tmpdir(), 'fuckmp-naive-group-'))
  dirs.push(root)
  const src = join(root, 'src')
  const output = join(root, 'dist')
  await cp(fixtures, src, { recursive: true })
  const compiler = new Vue3MiniprogramCompiler({ input: src, output, appId: 'wx1234567890abcdef' })
  const result = await compiler.compile()
  const runtimeModules = new Map<string, { exports: unknown }>()
  const load = (path: string, kind: 'Page' | 'Component') => loadWeChatRegistration(output, path, kind, runtimeModules)
  return {
    result,
    page: await load('pages/form/index', 'Page'),
    group: await load('components/NCheckboxGroup', 'Component'),
    checkbox: await load('components/NCheckbox', 'Component'),
    input: await load('components/NInput', 'Component'),
    switcher: await load('components/NSwitch', 'Component')
  }
}

function mount(options: any, props: Record<string, unknown> = {}) {
  const instance = createWeChatInstance(options, props)
  runWeChatLifecycle(instance, 'attached')
  return instance
}

describe('group ↔ item 原生 relations', () => {
  it('插槽中的 v-for 子项注入最近 group 的响应式值并调用其方法', async () => {
    const { result, page, group, checkbox } = await compileFixtures()
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    expect(group.js).not.toContain('provide/inject 降级')
    expect(page.wxml).toContain('<n-checkbox wx:for="{{options}}"')

    expect(group.options.relations).toEqual({
      'fmp-provide-k_n_2d_checkbox_2d_group': { type: 'descendant', target: expect.any(Object) }
    })
    const childRelation = checkbox.options.relations['fmp-inject-k_n_2d_checkbox_2d_group']
    expect(childRelation).toMatchObject({ type: 'ancestor', target: group.options.behaviors[0] })
    expect(group.options.relations['fmp-provide-k_n_2d_checkbox_2d_group'].target).toBe(checkbox.options.behaviors[0])

    const owner = mount(group.options, { value: ['a'] })
    const items = ['a', 'b', 'c'].map(value => mount(checkbox.options, { value, label: value }))
    const unlinks = items.map(item => linkWeChatRelations(item, [owner]))
    expect(items.map(item => item.data.checked)).toEqual([true, false, false])
    expect(items[0]!.data.group).toEqual({ value: { value: ['a'] }, disabled: { value: false } })

    dispatchWeChatEvent(items[1]!, checkbox.wxml, '.n-checkbox', 'tap')
    await flushWeChatWatchers()
    expect(owner.triggerEvent).toHaveBeenLastCalledWith('update:value', ['a', 'b'])
    expect(items.map(item => item.data.checked)).toEqual([true, true, false])

    // 父组件回写 v-model 后，property 更新同样通知所有子项。
    setWeChatProperties(owner, { value: ['c'] })
    expect(items.map(item => item.data.checked)).toEqual([false, false, true])

    setWeChatProperties(owner, { disabled: true })
    dispatchWeChatEvent(items[0]!, checkbox.wxml, '.n-checkbox', 'tap')
    await flushWeChatWatchers()
    expect(owner.triggerEvent).toHaveBeenCalledTimes(1)

    // 卸载：unlinked + detached 后不再响应 group 变化。
    expect(items[2]!.data.checked).toBe(true)
    unlinks[2]!()
    runWeChatLifecycle(items[2]!, 'detached')
    expect(items[2]!.data).toMatchObject({ group: null, checked: false })
    setWeChatProperties(owner, { value: ['a', 'c'] })
    expect(items[2]!.data.checked).toBe(false)
    expect(items.slice(0, 2).map(item => item.data.checked)).toEqual([true, false])
  })

  it('嵌套 group 时子项绑定最近的 group（shadowing），解除后回退到默认值', async () => {
    const { group, checkbox } = await compileFixtures()
    const outer = mount(group.options, { value: ['x'] })
    const inner = mount(group.options, { value: [] })
    const item = mount(checkbox.options, { value: 'x' })
    expect(item.data.checked).toBe(false)
    const unlink = linkWeChatRelations(item, [inner, outer])
    expect(item.data.checked).toBe(false)
    setWeChatProperties(outer, { value: [] })
    setWeChatProperties(inner, { value: ['x'] })
    expect(item.data.checked).toBe(true)
    unlink()
    expect(item.data.group).toBeNull()
    expect(item.data.checked).toBe(false)
  })
})

describe('defineModel 具名模型', () => {
  it('v-model:value 与 v-model:checked 生成原生 property、update 事件和父级写回', async () => {
    const { page, input, switcher } = await compileFixtures()
    expect(page.wxml).toMatch(/<n-input value="\{\{text\}\}" bind:update:value="(\w+)"/)
    expect(page.wxml).toMatch(/<n-switch checked="\{\{enabled\}\}" bind:update:checked="(\w+)"/)
    expect(input.options.properties.value).toMatchObject({ value: '' })
    expect(switcher.options.properties.checked).toMatchObject({ value: false })

    const field = mount(input.options)
    dispatchWeChatEvent(field, input.wxml, '.n-input', 'input', { value: 'hi' })
    expect(field.triggerEvent).toHaveBeenCalledWith('update:value', 'hi')
    const toggle = mount(switcher.options)
    dispatchWeChatEvent(toggle, switcher.wxml, '.n-switch', 'tap')
    expect(toggle.triggerEvent).toHaveBeenCalledWith('update:checked', true)

    const host = createWeChatInstance(page.options)
    runWeChatLifecycle(host, 'onLoad')
    dispatchWeChatEvent(host, page.wxml, 'n-input', 'update:value', 'hi')
    dispatchWeChatEvent(host, page.wxml, 'n-switch', 'update:checked', true)
    await flushWeChatWatchers()
    expect(host.data).toMatchObject({ text: 'hi', enabled: true })
  })
})
