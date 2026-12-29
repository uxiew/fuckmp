/**
 * FuckMP UI Wave 1 反向驱动编译器增强回归测试：
 * 1. 动态数值范围 `v-for="n in count"`（Number props / ref / computed / reactive / 算术表达式 -> wxsH.range 1..N）
 * 2. `defineOptions({ name: '...' })` 静态擦除（含 inline 与 native 组件，保留动态/未知选项明确降级）
 * 3. `<template fmp-mode="native" :fmp-host-style="...">` 声明式自定义组件宿主节点样式编译期折叠与动态降级
 * 4. 跨相对文件多跳 `import type` / `export type` / `export *` 联合类型递归展开
 */

import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { extractTemplateHostStyleSpec, mergeCallSiteHostStyle, resolveCallSiteHostStyle } from '@/compiler/compiler-host-style.js'
import { isNumericForSource } from '@/transformer/vue-template-numeric-for.js'
import { createDefineOptionsDegradeRecord } from '@/utils/define-options-utils.js'
import { createInitialTransformContext } from '@/compiler/transform-context.js'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'fmp-wave1-'))
})

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

async function compileProject(sources: Record<string, string>) {
  const input = join(root, 'input')
  const output = join(root, 'output')
  await Promise.all(
    Object.entries(sources).map(async ([name, sfc]) => {
      const file = join(input, `${name}.vue`)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, sfc)
    })
  )
  const result = await new Vue3MiniprogramCompiler({ input, output, appId: 'touristappid' }).compile()
  return { result, output }
}

describe('Wave 1 编译器协同增强', () => {
  it('动态数值范围 v-for 对 Number prop、ref<number>、数值型 computed 与算术表达式均编译为 1..N 的 wxsH.range', async () => {
    const { result, output } = await compileProject({
      'components/StarRate': `
        <template>
          <view class="rate">
            <text v-for="star in props.count" :key="star" class="star">{{ star }}</text>
            <text v-for="line in clampedRepeat" :key="line" class="skeleton">{{ line }}</text>
            <text v-for="extra in stepCount + 1" :key="extra" class="step">{{ extra }}</text>
            <text v-for="tag in labels" :key="tag" class="label">{{ tag }}</text>
          </view>
        </template>
        <script setup lang="ts">
        import { computed, ref } from 'vue'
        defineOptions({ name: 'NRate' })
        const props = withDefaults(defineProps<{ count?: number; repeat?: number }>(), {
          count: 5,
          repeat: 3
        })
        const stepCount = ref(2)
        const labels = ref(['低', '中', '高'])
        const clampedRepeat = computed(() => Math.max(1, props.repeat))
        </script>
      `,
      'pages/index/index': `
        <template>
          <view>
            <StarRate :count="4" :repeat="2" />
          </view>
        </template>
        <script setup lang="ts">
        import StarRate from '../../components/StarRate.vue'
        </script>
      `
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const wxml = await readFile(join(output, 'components/StarRate.wxml'), 'utf8')
    expect(wxml).toContain('<wxs src="../helpers.wxs" module="wxsH" />')
    expect(wxml).toContain('wx:for="{{wxsH.range(count)}}"')
    expect(wxml).toContain('wx:for="{{wxsH.range(clampedRepeat)}}"')
    expect(wxml).toContain('wx:for="{{wxsH.range(stepCount + 1)}}"')
    expect(wxml).toContain('wx:for="{{labels}}"')
    expect(wxml).not.toContain('wxsH.range(labels)')

    const helpersSource = await readFile(join(output, 'helpers.wxs'), 'utf8')
    const sandbox: Record<string, unknown> = { module: { exports: {} } }
    runInContext(helpersSource, createContext(sandbox))
    const wxsH = (sandbox.module as { exports: { range: (n: unknown) => number[] } }).exports
    expect(wxsH.range(5)).toEqual([1, 2, 3, 4, 5])
    expect(wxsH.range(3.9)).toEqual([1, 2, 3])
    expect(wxsH.range('4')).toEqual([1, 2, 3, 4])
    expect(wxsH.range(0)).toEqual([])
    expect(wxsH.range(-2)).toEqual([])
    expect(wxsH.range(undefined)).toEqual([])
  })

  it('支持在 native 与 inline 组件中编译期擦除静态 defineOptions({ name })，并对动态 name 保持明确降级告警', async () => {
    const { result, output } = await compileProject({
      'components/InlineGap': `
        <template fmp-mode="inline">
          <view class="gap"><slot /></view>
        </template>
        <script setup lang="ts">
        defineOptions({ name: 'NInlineGap' })
        withDefaults(defineProps<{ vertical?: boolean }>(), { vertical: false })
        </script>
      `,
      'components/DynamicNamed': `
        <template>
          <view>Dynamic</view>
        </template>
        <script setup lang="ts">
        const dynamicTitle = 'RuntimeName'
        defineOptions({ name: dynamicTitle })
        </script>
      `,
      'pages/index/index': `
        <template>
          <InlineGap><DynamicNamed /></InlineGap>
        </template>
        <script setup lang="ts">
        import InlineGap from '../../components/InlineGap.vue'
        import DynamicNamed from '../../components/DynamicNamed.vue'
        </script>
      `
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]?.message).toContain('defineOptions 降级: 微信原生目标不支持 name')

    const pageWxml = await readFile(join(output, 'pages/index/index.wxml'), 'utf8')
    expect(pageWxml).toContain('<view class="gap"><dynamic-named')
    const dynamicJs = await readFile(join(output, 'components/DynamicNamed.js'), 'utf8')
    expect(dynamicJs).toContain('defineOptions 降级')
  })

  it('将 <template :fmp-host-style> 按调用点静态或动态 props 折叠/降级到 <n-*> 宿主节点，且不污染 fmp-attrs-style', async () => {
    const { result, output } = await compileProject({
      'components/HostButton': `
        <template fmp-mode="native" :fmp-host-style="props.block ? 'display: block; width: 100%;' : ''">
          <button class="host-btn"><slot /></button>
        </template>
        <script setup lang="ts">
        defineOptions({ name: 'NHostButton' })
        const props = withDefaults(defineProps<{ block?: boolean; type?: 'default' | 'primary' }>(), {
          block: false,
          type: 'default'
        })
        </script>
      `,
      'pages/index/index': `
        <template>
          <view class="stack">
            <HostButton>普通按钮</HostButton>
            <HostButton block style="--btn-accent: #18a058">静态块级</HostButton>
            <HostButton :block="fullWidth">动态块级</HostButton>
          </view>
        </template>
        <script setup lang="ts">
        import { ref } from 'vue'
        import HostButton from '../../components/HostButton.vue'
        const fullWidth = ref(true)
        </script>
      `
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const pageWxml = await readFile(join(output, 'pages/index/index.wxml'), 'utf8')
    expect(pageWxml).toMatch(/<host-button>普通按钮<\/host-button>/)
    expect(pageWxml).toContain('block="{{true}}"')
    expect(pageWxml).toContain('fmp-attrs-style="--btn-accent: #18a058"')
    expect(pageWxml).toContain('style="display: block; width: 100%;"')
    expect(pageWxml).toContain(`style="{{(fullWidth) ? 'display: block; width: 100%;' : ''}}"`)
  })

  it('完整覆盖数值判定、宿主样式求值（含静态/动态/回退分支）与 defineOptions 工具的单元边界', () => {
    const ctx = createInitialTransformContext('Comp.vue', false)
    ctx.props = {
      count: { type: Number, default: 5 },
      rawNum: Number,
      inferredNum: { default: 3 },
      ctorStr: String,
      block: Boolean,
      fullWidth: { type: Boolean },
      align: { type: String, default: 'start' },
      optionalText: { type: String }
    }
    ctx.propNamespaces = new Set(['props'])
    ctx.propAliases = new Map([['aliasedCount', 'count']])
    ctx.data = {
      plainTotal: 6,
      plainBox: { cols: 2, label: 'grid' }
    }
    ctx.reactiveVariables = new Map([
      ['state', { name: 'state', type: 'reactive', initialValue: { total: 4, title: 'x' } }],
      ['stepRef', { name: 'stepRef', type: 'ref', initialValue: 2 }],
      ['derived', { name: 'derived', type: 'computed', initialValue: null }],
      ['blockDerived', { name: 'blockDerived', type: 'computed', initialValue: null }],
      ['retDerived', { name: 'retDerived', type: 'computed', initialValue: null }],
      ['badDerived', { name: 'badDerived', type: 'computed', initialValue: null }],
      ['emptyDerived', { name: 'emptyDerived', type: 'computed', initialValue: null }],
      ['cycleA', { name: 'cycleA', type: 'computed', initialValue: null }]
    ])
    ctx.computed.derived = { getter: '() => Number.parseInt(String(this.data.count), 10) * 2' }
    ctx.computed.blockDerived = { getter: 'function() { return Math.max(1, parseInt("3", 10)) }' }
    ctx.computed.retDerived = { getter: 'return this.properties.rawNum + this.stepRef.value;' }
    ctx.computed.badDerived = { getter: 'return ???;' }
    ctx.computed.emptyDerived = { getter: '   ' }
    ctx.computed.cycleA = { getter: '() => cycleA + 1' }
    ctx.setupInitializers = new Map([['fixedCols', { kind: 'static', value: 3 }]])

    // 数值源静态判定全分支
    expect(isNumericForSource('', ctx)).toBe(false)
    expect(isNumericForSource('4', ctx)).toBe(true)
    expect(isNumericForSource('???', ctx)).toBe(false)
    expect(isNumericForSource('aliasedCount', ctx)).toBe(true)
    expect(isNumericForSource('rawNum', ctx)).toBe(true)
    expect(isNumericForSource('inferredNum', ctx)).toBe(true)
    expect(isNumericForSource('ctorStr', ctx)).toBe(false)
    expect(isNumericForSource('plainTotal', ctx)).toBe(true)
    expect(isNumericForSource('plainBox.cols', ctx)).toBe(true)
    expect(isNumericForSource('plainBox.label', ctx)).toBe(false)
    expect(isNumericForSource('this.plainTotal', ctx)).toBe(true)
    expect(isNumericForSource('this.data.count', ctx)).toBe(true)
    expect(isNumericForSource('this.properties.rawNum', ctx)).toBe(true)
    expect(isNumericForSource('this.stepRef.value', ctx)).toBe(true)
    expect(isNumericForSource('this.other.foo', ctx)).toBe(false)
    expect(isNumericForSource('props.count', ctx)).toBe(true)
    expect(isNumericForSource('props[0]', ctx)).toBe(false)
    expect(isNumericForSource('(getObj()).count', ctx)).toBe(false)
    expect(isNumericForSource('state.total', ctx)).toBe(true)
    expect(isNumericForSource('state.title', ctx)).toBe(false)
    expect(isNumericForSource('fixedCols', ctx)).toBe(true)
    expect(isNumericForSource('derived', ctx)).toBe(true)
    expect(isNumericForSource('blockDerived', ctx)).toBe(true)
    expect(isNumericForSource('retDerived', ctx)).toBe(true)
    expect(isNumericForSource('badDerived', ctx)).toBe(false)
    expect(isNumericForSource('emptyDerived', ctx)).toBe(false)
    expect(isNumericForSource('cycleA', ctx)).toBe(false)
    expect(isNumericForSource('Number(align)', ctx)).toBe(true)
    expect(isNumericForSource('unknownFn(count)', ctx)).toBe(false)
    expect(isNumericForSource('Math.unknownMethod(count)', ctx)).toBe(false)
    expect(isNumericForSource('count > 0 ? count : 1', ctx)).toBe(true)
    expect(isNumericForSource('count || 1', ctx)).toBe(true)
    expect(isNumericForSource('-count', ctx)).toBe(true)
    expect(isNumericForSource('!count', ctx)).toBe(false)
    expect(isNumericForSource('align + count', ctx)).toBe(false)
    expect(isNumericForSource('count === 5', ctx)).toBe(false)
    expect(isNumericForSource('[1, 2]', ctx)).toBe(false)

    // 宿主样式提取全分支
    expect(extractTemplateHostStyleSpec(undefined)).toBeUndefined()
    expect(extractTemplateHostStyleSpec({ 'fmp-host-style': 'display: block;' })).toEqual({
      kind: 'static',
      css: 'display: block;'
    })
    expect(extractTemplateHostStyleSpec({ 'fmp-host-style-expr': "props.block ? 'width: 100%' : ''" })).toEqual({
      kind: 'expr',
      source: "props.block ? 'width: 100%' : ''"
    })
    expect(
      extractTemplateHostStyleSpec(
        {},
        `<template v-bind:fmp-host-style="'display: flex;'"><view /></template>`
      )
    ).toEqual({ kind: 'expr', source: "'display: flex;'" })

    // 宿主样式求值（静态、动态、非法语法、未知标识、逻辑/二元/一元/三元运算）
    expect(resolveCallSiteHostStyle(ctx, new Map(), v => v)).toBeUndefined()
    ctx.nativeHostStyle = { kind: 'static', css: 'display: block;' }
    expect(resolveCallSiteHostStyle(ctx, new Map(), v => v)).toBe('display: block;')
    ctx.nativeHostStyle = { kind: 'static', css: '' }
    expect(resolveCallSiteHostStyle(ctx, new Map(), v => v)).toBeUndefined()

    ctx.nativeHostStyle = { kind: 'expr', source: '???' }
    expect(resolveCallSiteHostStyle(ctx, new Map(), v => v)).toBeUndefined()

    ctx.nativeHostStyle = { kind: 'expr', source: 'unknownIdent' }
    expect(resolveCallSiteHostStyle(ctx, new Map(), v => v)).toBeUndefined()

    ctx.nativeHostStyle = { kind: 'expr', source: 'other.block' }
    expect(resolveCallSiteHostStyle(ctx, new Map(), v => v)).toBeUndefined()

    ctx.nativeHostStyle = { kind: 'expr', source: '-props.count' }
    expect(resolveCallSiteHostStyle(ctx, new Map(), v => v)).toBeUndefined()

    ctx.nativeHostStyle = { kind: 'expr', source: '[props.block]' }
    expect(resolveCallSiteHostStyle(ctx, new Map(), v => v)).toBeUndefined()

    ctx.nativeHostStyle = { kind: 'expr', source: 'props.count / 2' }
    expect(resolveCallSiteHostStyle(ctx, new Map(), v => v)).toBeUndefined()

    ctx.nativeHostStyle = {
      kind: 'expr',
      source: "!props.block && props.align !== 'end' ? null : 'width: ' + (props.count * 10) + 'px;'"
    }
    expect(resolveCallSiteHostStyle(ctx, new Map(), v => v)).toBeUndefined()
    expect(
      resolveCallSiteHostStyle(
        ctx,
        new Map([['block', ''], ['align', "{{'end'}}"], ['count', '{{8}}']]),
        v => v
      )
    ).toBe('width: 80px;')

    // 动态回退求值（含 kebab-case 属性、混合插值、逻辑 ?? / ||、动态一元 !、动态二元）
    ctx.nativeHostStyle = {
      kind: 'expr',
      source: "(!fullWidth || (optionalText ?? 'auto') === align) ? 'width: 100%;' : ''"
    }
    const dynOut = resolveCallSiteHostStyle(
      ctx,
      new Map([
        ['full-width', '{{isWide}}'],
        ['optional-text', 'mode-{{cur}}'],
        ['align', 'end']
      ]),
      v => `'${v}'`
    )
    expect(dynOut).toContain('{{')
    expect(dynOut).toContain('!((isWide))')

    ctx.nativeHostStyle = {
      kind: 'expr',
      source: "(optionalText || null) ?? 'display: block;'"
    }
    expect(resolveCallSiteHostStyle(ctx, new Map([['optionalText', '{{null}}']]), v => v)).toBe('display: block;')
    expect(resolveCallSiteHostStyle(ctx, new Map([['optionalText', '']]), v => v)).toBe('display: block;')

    // mergeCallSiteHostStyle 合并分支
    expect(mergeCallSiteHostStyle('display: block;', undefined)).toBe('display: block;')
    expect(mergeCallSiteHostStyle('display: block', 'opacity: 0.8;')).toBe('display: block; opacity: 0.8;')
    expect(mergeCallSiteHostStyle('display: block;', '{{dynStyle}}')).toBe('display: block;{{dynStyle}}')

    expect(createDefineOptionsDegradeRecord({ name: 'NTag', inheritAttrs: true }).unsupported).toBe(false)
    expect(createDefineOptionsDegradeRecord({ name: '' }).unsupported).toBe(true)
    expect(createDefineOptionsDegradeRecord(null).unsupported).toBe(true)
  })

  it('defineProps 泛型支持跨多个相对类型文件的多跳 import type、re-export、export *、对象字面量类型及环路保护', async () => {
    const input = join(root, 'input')
    const output = join(root, 'output')
    await mkdir(join(input, 'shared'), { recursive: true })
    await mkdir(join(input, 'collapse'), { recursive: true })
    await mkdir(join(input, 'collapse-item'), { recursive: true })
    await mkdir(join(input, 'pages/index'), { recursive: true })

    await writeFile(
      join(input, 'shared/tokens.ts'),
      'export type PanelKey = string | number\nexport type RecursiveAlias = RecursiveAlias\nexport interface NestedObj { a: string }\n'
    )
    await writeFile(
      join(input, 'collapse/barrel.ts'),
      "export * from '../shared/tokens.js'\n"
    )
    await writeFile(
      join(input, 'collapse/types.ts'),
      "export type { PanelKey as CollapseName, RecursiveAlias, NestedObj } from './barrel.js'\n"
    )
    await writeFile(
      join(input, 'collapse-item/types.ts'),
      "import type { CollapseName, RecursiveAlias, NestedObj } from '../collapse/types'\nimport type { Ghost } from './missing'\nexport interface ItemProps { name: CollapseName; cycle?: RecursiveAlias; meta?: NestedObj; ghost?: Ghost; title?: string }\n"
    )
    await writeFile(
      join(input, 'collapse-item/Item.vue'),
      `<template><view>{{ props.name }}</view></template>
<script setup lang="ts">
import type { ItemProps } from './types'
const props = withDefaults(defineProps<ItemProps>(), { title: '' })
</script>`
    )
    await writeFile(
      join(input, 'collapse-item/InlineLiteral.vue'),
      `<template><view>{{ props.code }}</view></template>
<script setup lang="ts">
import type { CollapseName } from '../collapse/types'
const props = defineProps<{ code: CollapseName }>()
</script>`
    )
    await writeFile(
      join(input, 'pages/index/index.vue'),
      `<template><view><Item name="shipping" /><InlineLiteral :code="1" /></view></template>
<script setup lang="ts">
import Item from '../../collapse-item/Item.vue'
import InlineLiteral from '../../collapse-item/InlineLiteral.vue'
</script>`
    )

    const result = await new Vue3MiniprogramCompiler({ input, output, appId: 'touristappid' }).compile()
    expect(result.errors).toEqual([])
    const itemJs = await readFile(join(output, 'collapse-item/Item.js'), 'utf8')
    expect(itemJs).toMatch(/name:\s*\{\s*type:\s*null,\s*value:\s*null\s*\}/)
    const literalJs = await readFile(join(output, 'collapse-item/InlineLiteral.js'), 'utf8')
    expect(literalJs).toMatch(/code:\s*\{\s*type:\s*null,\s*value:\s*null\s*\}/)
  })
})
