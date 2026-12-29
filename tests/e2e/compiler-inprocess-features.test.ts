import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { separateMixedSetupExports, isVueSetupDependency } from '@/compiler/compiler-mixed-setup-exports.js'
import { isSerializableJson, readSerializableExports } from '@/compiler/compiler-serializable-exports.js'
import { PackageSfcResolver } from '@/compiler/package-sfc-resolver.js'
import {
  createWeChatInstance,
  dispatchWeChatEvent,
  flushWeChatWatchers,
  linkWeChatRelations,
  loadWeChatRegistration,
  runWeChatLifecycle,
  setWeChatProperties
} from '../helpers/native-wechat.js'

describe('编译器核心特性进程内集成与边界覆盖', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await rm(dir, { recursive: true, force: true })
    }
  })

  async function createProject(files: Record<string, string>, mode: 'development' | 'production' = 'development') {
    const root = await mkdtemp(join(tmpdir(), 'fmp-inproc-'))
    tempDirs.push(root)
    const input = join(root, 'src')
    const output = join(root, 'dist')

    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = join(input, relPath)
      await mkdir(dirname(fullPath), { recursive: true })
      await writeFile(fullPath, content, 'utf8')
    }

    const compiler = new Vue3MiniprogramCompiler({
      input,
      output,
      appId: 'touristappid',
      mode
    })
    const result = await compiler.compile()
    return { root, input, output, result }
  }

  it('进程内编译并运行默认/具名 CSS Modules、useCssModule 与模板静态重写，同时拦截非法动态访问', async () => {
    const { output, result } = await createProject({
      'app.vue': `<script setup lang="ts">\nconst appReady = true\nvoid appReady\n</script>`,
      'pages/index.vue': `
        <template>
          <view :class="[$style.card, { [$style.active]: active }, \`\${theme.badge} extra\`]">
            <text :class="chipClass">{{ label }}</text>
          </view>
        </template>
        <script setup lang="ts">
        import { computed, ref, useCssModule } from 'vue'
        import * as VueNs from 'vue'

        const active = ref(true)
        const base = useCssModule()
        const themed = VueNs.useCssModule('theme')
        const label = ref('css-mod')
        const chipClass = computed(() => base.chip + ' ' + themed.accent)
        </script>
        <style module>
        .card { padding: 12px; }
        .active { opacity: 1; }
        .chip { font-size: 12px; }
        </style>
        <style module="theme">
        .badge { border-radius: 8px; }
        .accent { color: #18a058; }
        </style>
      `
    })

    expect(result.errors).toEqual([])
    const wxss = await readFile(join(output, 'pages/index.wxss'), 'utf8')
    expect(wxss).toMatch(/\.fmp-[a-f0-9]{12}-card/)
    expect(wxss).toMatch(/\.fmp-[a-f0-9]{12}-accent/)

    const pageReg = await loadWeChatRegistration(output, 'pages/index', 'Page')
    const page = createWeChatInstance(pageReg.options)
    runWeChatLifecycle(page, 'onLoad', {})
    await flushWeChatWatchers()
    expect(String(page.data.chipClass ?? page.viewData.chipClass)).toMatch(
      /fmp-[a-f0-9]{12}-chip fmp-[a-f0-9]{12}-accent/
    )

    // 错误分支 1：useCssModule 非静态参数
    const badArg = await createProject({
      'pages/index.vue': `
        <template><view /></template>
        <script setup lang="ts">
        import { useCssModule } from 'vue'
        const name = 'theme'
        const s = useCssModule(name)
        console.log(s)
        </script>
        <style module>.a { color: red; }</style>
      `
    })
    expect(badArg.result.errors[0]?.message).toContain('useCssModule 需要静态模块名')

    // 错误分支 2：useCssModule 找不到对应 <style module>
    const missingMod = await createProject({
      'pages/index.vue': `
        <template><view /></template>
        <script setup lang="ts">
        import { useCssModule } from 'vue'
        const s = useCssModule('missing')
        console.log(s)
        </script>
        <style module>.a { color: red; }</style>
      `
    })
    expect(missingMod.result.errors[0]?.message).toContain('useCssModule 找不到模块 missing')

    // 错误分支 3：模板使用 $style 但未声明 <style module>
    const missingStyleBlock = await createProject({
      'pages/index.vue': `
        <template><view :class="$style.box" /></template>
        <script setup lang="ts"></script>
      `
    })
    expect(missingStyleBlock.result.errors[0]?.message).toContain('模板 $style 需要 <style module> 声明')

    // 错误分支 4：模板动态键访问 $style[key]
    const dynamicKey = await createProject({
      'pages/index.vue': `
        <template><view :class="$style[key]" /></template>
        <script setup lang="ts">
        import { ref } from 'vue'
        const key = ref('box')
        </script>
        <style module>.box { color: red; }</style>
      `
    })
    expect(dynamicKey.result.errors[0]?.message).toContain('模板不能动态查找 CSS module')
  })

  it('进程内编译并运行 app.vue globalProperties 静态注入（含 TS 非空断言）、v-for 局部变量遮蔽与非法修改拦截', async () => {
    const { output, result } = await createProject({
      'app.vue': `
        <script setup lang="ts">
        import { createApp } from 'vue'
        const app = createApp({})
        app.config.globalProperties.$brand = 'FuckMP'
        app.config.globalProperties.$cfg = { tier: 'dogfood' }
        </script>
      `,
      'pages/index.vue': `
        <template>
          <view>
            <text class="brand">{{ $brand }}:{{ $cfg.tier }}</text>
            <text class="computed">{{ summary }}</text>
            <view v-for="$brand in localItems" :key="$brand">{{ $brand }}</view>
          </view>
        </template>
        <script setup lang="ts">
        import { computed, getCurrentInstance, ref } from 'vue'
        const inst = getCurrentInstance()
        const localItems = ref(['local-1', 'local-2'])
        const summary = computed(
          () => inst!.appContext.config.globalProperties.$brand + '-' + getCurrentInstance()!.appContext.config.globalProperties.$cfg.tier
        )
        </script>
      `
    })

    expect(result.errors).toEqual([])
    const pageReg = await loadWeChatRegistration(output, 'pages/index', 'Page')
    const page = createWeChatInstance(pageReg.options)
    runWeChatLifecycle(page, 'onLoad', {})
    await flushWeChatWatchers()
    expect(page.data.summary ?? page.viewData.summary).toBe('FuckMP-dogfood')
    const globalKey = Object.keys(page.viewData).find(key => key.startsWith('__fmpGlobal'))
    expect(globalKey).toBeDefined()
    expect(page.viewData[globalKey!]).toBe('FuckMP')

    // 错误分支 1：app.vue 赋动态值或非 $ 前缀属性
    const badAppGlobal = await createProject({
      'app.vue': `
        <script setup lang="ts">
        import { createApp } from 'vue'
        const app = createApp({})
        app.config.globalProperties.notDollar = 'bad'
        </script>
      `,
      'pages/index.vue': `<template><view /></template><script setup lang="ts"></script>`
    })
    expect(badAppGlobal.result.errors[0]?.message).toContain('原生 app.config.globalProperties 只支持在 app.vue 顶层')

    // 错误分支 2：页面读取未声明的 globalProperties
    const badPageGlobal = await createProject({
      'app.vue': `
        <script setup lang="ts">
        import { createApp } from 'vue'
        const app = createApp({})
        app.config.globalProperties.$brand = 'FuckMP'
        </script>
      `,
      'pages/index.vue': `
        <template><view /></template>
        <script setup lang="ts">
        import { getCurrentInstance } from 'vue'
        const inst = getCurrentInstance()
        const missing = inst!.appContext.config.globalProperties.$missing
        console.log(missing)
        </script>
      `
    })
    expect(badPageGlobal.result.errors[0]?.message).toContain('原生 globalProperties 仅支持读取 app.vue 已声明的静态属性')
  })

  it('覆盖可序列化导出、混合 composable+常量模块拆分、模板导入窄快照与非法写/调用诊断', async () => {
    expect(isVueSetupDependency('vue')).toBe(true)
    expect(isVueSetupDependency('@vue/reactivity')).toBe(true)
    expect(isVueSetupDependency('./local')).toBe(false)

    expect(isSerializableJson({ a: 1, b: ['ok', true, null] })).toBe(true)
    expect(isSerializableJson(Number.POSITIVE_INFINITY)).toBe(false)
    expect(isSerializableJson(JSON.parse('{"__proto__": {"polluted": 1}}'))).toBe(false)

    expect(
      separateMixedSetupExports(`
        import { ref } from 'vue'
        export const STEP = 2
        export class Formatter {}
        export enum Mode { Fast = 'fast' }
        export function useCounter() {
          const count = ref(0)
          return { count }
        }
        export default useCounter
      `)
    ).toEqual({
      plain: ['STEP', 'Formatter', 'Mode'],
      composables: new Set(['useCounter', 'default'])
    })
    expect(separateMixedSetupExports(`import 'vue'; export const X = 1`)).toBeUndefined()
    expect(separateMixedSetupExports(`export * from './other'`)).toBeUndefined()

    const { input, output, result } = await createProject({
      'shared/constants.ts': `
        const DEFAULT_BADGE = { label: 'Pro', level: 3 }
        export const LIMITS = { max: 10, nested: { enabled: true }, tags: ['a', 'b'] }
        export const TITLE = '常量标题'
        export { DEFAULT_BADGE as BADGE }
        export default { version: 1 }
      `,
      'shared/mixed.ts': `
        import { computed, ref } from 'vue'
        export const META = { prefix: '计数' }
        export function useCounter(initial: number) {
          const count = ref(initial)
          const doubled = computed(() => count.value * 2)
          const inc = () => { count.value += 1 }
          return { count, doubled, inc }
        }
      `,
      'pages/index.vue': `
        <template>
          <view v-if="LIMITS.nested.enabled">
            <text class="head">{{ TITLE }} - {{ META.prefix }} - {{ BADGE.label }} - {{ pkg.version }}</text>
            <text class="num">{{ count }}/{{ LIMITS.max }} ({{ LIMITS.tags.length }})</text>
            <button class="inc" @tap="inc">+</button>
          </view>
        </template>
        <script setup lang="ts">
        import pkg, { BADGE, LIMITS, TITLE } from '../shared/constants'
        import { META, useCounter } from '../shared/mixed'

        const { count, inc } = useCounter(3)
        </script>
      `
    })

    expect(result.errors).toEqual([])
    const serializableSet = await readSerializableExports(join(input, 'shared/constants.ts'))
    expect([...serializableSet].sort()).toEqual(['BADGE', 'LIMITS', 'TITLE', 'default'])

    const pageReg = await loadWeChatRegistration(output, 'pages/index', 'Page')
    const page = createWeChatInstance(pageReg.options)
    runWeChatLifecycle(page, 'onLoad', {})
    await flushWeChatWatchers()
    expect(page.viewData.count).toBe(3)
    expect(page.viewData.LIMITS).toMatchObject({ max: 10, nested: { enabled: true } })
    dispatchWeChatEvent(page, pageReg.wxml, '.inc', 'tap')
    await flushWeChatWatchers()
    expect(page.viewData.count).toBe(4)

    // 错误分支 1：修改模板读取的导入对象
    const mutatedImport = await createProject({
      'shared/cfg.ts': `export const CFG = { max: 5 }`,
      'pages/index.vue': `
        <template><text>{{ CFG.max }}</text></template>
        <script setup lang="ts">
        import { CFG } from '../shared/cfg'
        CFG.max = 99
        </script>
      `
    })
    expect(mutatedImport.result.errors[0]?.message).toContain('不能修改模板读取的导入值 CFG')

    // 错误分支 2：模板直接调用导入工具函数
    const calledImport = await createProject({
      'shared/fn.ts': `export function fmt(v: number) { return String(v) }`,
      'pages/index.vue': `
        <template><text>{{ fmt(1) }}</text></template>
        <script setup lang="ts">
        import { fmt } from '../shared/fn'
        </script>
      `
    })
    expect(calledImport.result.errors[0]?.message).toContain('原生模板不能调用导入的工具函数 fmt')
  })

  it('进程内编译原生 defineAsyncComponent（含跨分包 loadingComponent 占位映射）并拒绝不支持选项', async () => {
    const { output, result } = await createProject({
      'fuckmp.config.json': JSON.stringify({
        app: {
          subPackages: [
            {
              root: 'pkgA',
              pages: ['pages/detail']
            }
          ]
        }
      }),
      'components/AsyncCard.vue': `<template><view>async-card</view></template><script setup lang="ts"></script>`,
      'components/SkeletonBox.vue': `<template><view>loading...</view></template><script setup lang="ts"></script>`,
      'pkgA/components/AsyncPanel.vue': `<template><view>async-panel</view></template><script setup lang="ts"></script>`,
      'pkgA/pages/detail.vue': `<template><view>sub-detail</view></template><script setup lang="ts"></script>`,
      'pages/index.vue': `
        <template>
          <view>
            <AsyncCard />
            <AsyncPanel />
          </view>
        </template>
        <script setup lang="ts">
        import { defineAsyncComponent } from 'vue'
        import * as VueNs from 'vue'
        import SkeletonBox from '../components/SkeletonBox.vue'

        const AsyncCard = defineAsyncComponent(() => import('../components/AsyncCard.vue'))
        const AsyncPanel = VueNs.defineAsyncComponent({
          loader: () => import('../pkgA/components/AsyncPanel.vue'),
          loadingComponent: SkeletonBox
        })
        </script>
      `
    })

    expect(result.errors).toEqual([])
    const pageJson = JSON.parse(await readFile(join(output, 'pages/index.json'), 'utf8'))
    expect(pageJson.usingComponents['async-card']).toBe('../components/AsyncCard')
    expect(pageJson.usingComponents['async-panel']).toBe('../pkgA/components/AsyncPanel')
    expect(pageJson.componentPlaceholder).toEqual({
      'async-panel': 'fmp-package-placeholder-async-panel'
    })

    const badAsync = await createProject({
      'components/AsyncCard.vue': `<template><view /></template><script setup lang="ts"></script>`,
      'pages/index.vue': `
        <template><AsyncCard /></template>
        <script setup lang="ts">
        import { defineAsyncComponent } from 'vue'
        const AsyncCard = defineAsyncComponent({
          loader: () => import('../components/AsyncCard.vue'),
          delay: 200
        })
        </script>
      `
    })
    expect(badAsync.result.errors[0]?.message).toContain('原生 defineAsyncComponent 仅能静态注册本地 Vue 组件')
  })

  it('覆盖开发模式与生产模式下的运行时 defineEmits 校验器注入与剥离', async () => {
    const files = {
      'components/ValidatedForm.vue': `
        <template>
          <view>
            <button class="valid" @tap="sendValid">ok</button>
            <button class="invalid" @tap="sendInvalid">bad</button>
            <button class="boom" @tap="sendBoom">boom</button>
          </view>
        </template>
        <script setup lang="ts">
        const emit = defineEmits({
          save: (amount: number) => amount > 0,
          explode: () => {
            throw new Error('validator crash')
          }
        })
        const sendValid = () => emit('save', 10)
        const sendInvalid = () => emit('save', -5)
        const sendBoom = () => emit('explode')
        </script>
      `,
      'pages/index.vue': `
        <template><ValidatedForm /></template>
        <script setup lang="ts">
        import ValidatedForm from '../components/ValidatedForm.vue'
        </script>
      `
    }

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const devBuild = await createProject(files, 'development')
      expect(devBuild.result.errors).toEqual([])
      const devReg = await loadWeChatRegistration(devBuild.output, 'components/ValidatedForm', 'Component')
      const devComp = createWeChatInstance(devReg.options)
      runWeChatLifecycle(devComp, 'created')
      runWeChatLifecycle(devComp, 'attached')

      warnSpy.mockClear()
      dispatchWeChatEvent(devComp, devReg.wxml, '.valid', 'tap')
      expect(warnSpy).not.toHaveBeenCalled()
      expect(devComp.triggerEvent).toHaveBeenLastCalledWith('save', 10)

      dispatchWeChatEvent(devComp, devReg.wxml, '.invalid', 'tap')
      expect(warnSpy).toHaveBeenCalledWith('Invalid event arguments: event validation failed for event "save".')
      expect(devComp.triggerEvent).toHaveBeenLastCalledWith('save', -5)

      dispatchWeChatEvent(devComp, devReg.wxml, '.boom', 'tap')
      expect(warnSpy).toHaveBeenCalledWith('Event validator threw for event "explode".')
      expect(devComp.triggerEvent).toHaveBeenLastCalledWith('explode')

      warnSpy.mockClear()
      const prodBuild = await createProject(files, 'production')
      expect(prodBuild.result.errors).toEqual([])
      const prodReg = await loadWeChatRegistration(prodBuild.output, 'components/ValidatedForm', 'Component')
      const prodComp = createWeChatInstance(prodReg.options)
      runWeChatLifecycle(prodComp, 'created')
      runWeChatLifecycle(prodComp, 'attached')
      dispatchWeChatEvent(prodComp, prodReg.wxml, '.invalid', 'tap')
      expect(warnSpy).not.toHaveBeenCalled()
      expect(prodComp.triggerEvent).toHaveBeenLastCalledWith('save', -5)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('进程内编译并运行组件 props 投影 watcher、深浅容器比较结果与多源监听', async () => {
    const { output, result } = await createProject({
      'components/WatchProbe.vue': `
        <template>
          <view>
            <text class="log">{{ logText }}</text>
            <button class="flip" @tap="flip">flip</button>
          </view>
        </template>
        <script setup lang="ts">
        import { computed, ref, watch, watchEffect } from 'vue'

        const props = defineProps<{ amount: number; label: string }>()
        const rows = ref([
          { id: 1, active: true },
          { id: 2, active: false }
        ])
        const flag = ref(true)
        const hits = ref(0)
        const effectCount = ref(0)

        watch(
          () => props.amount,
          () => {
            hits.value += 1
          }
        )

        watch(
          () => {
            return props['label']
          },
          () => {
            hits.value += 10
          }
        )

        watch(
          () => ({
            all: { ...props },
            active: rows.value.map(item => ({ active: item.active })).filter(item => item.active),
            top: rows.value.slice(0, 1),
            chosen: [rows.value[0], flag.value ? rows.value[0] : (rows.value[1] ?? null)]
          }),
          () => {
            hits.value += 100
          }
        )

        watch(
          [
            () => {
              const first = rows.value[0]
              return first?.active ?? null
            },
            () => [props.amount]
          ],
          () => {
            hits.value += 1000
          }
        )

        watchEffect(() => {
          const snap = { ...props }
          if (snap.amount >= 0) effectCount.value += 1
        })

        const logText = computed(() => hits.value + ':' + effectCount.value)
        const flip = () => {
          flag.value = !flag.value
          rows.value = [
            { id: 1, active: false },
            { id: 2, active: true }
          ]
        }
        </script>
      `,
      'pages/index.vue': `
        <template><WatchProbe :amount="1" label="init" /></template>
        <script setup lang="ts">
        import WatchProbe from '../components/WatchProbe.vue'
        </script>
      `
    })

    expect(result.errors).toEqual([])
    const compReg = await loadWeChatRegistration(output, 'components/WatchProbe', 'Component')
    const comp = createWeChatInstance(compReg.options, { amount: 1, label: 'init' })
    runWeChatLifecycle(comp, 'created')
    runWeChatLifecycle(comp, 'attached')
    await flushWeChatWatchers()
    expect(comp.viewData.effectCount).toBeGreaterThanOrEqual(1)

    setWeChatProperties(comp, { amount: 2, label: 'next' })
    await flushWeChatWatchers()
    expect(Number(comp.viewData.hits)).toBeGreaterThan(0)

    dispatchWeChatEvent(comp, compReg.wxml, '.flip', 'tap')
    await flushWeChatWatchers()
    expect(Number(comp.viewData.hits)).toBeGreaterThan(100)
  })

  it('进程内编译内联与 props provide/inject、isReadonly 守卫写入及未守卫只读写入拦截', async () => {
    const { output, result } = await createProject({
      'app.vue': `
        <script setup lang="ts">
        import { provide, readonly, ref, shallowReadonly } from 'vue'
        provide('inlineCount', ref(10))
        provide('roConfig', readonly({ nested: { limit: 5 }, tags: ['base'] }))
        provide('roTitle', shallowReadonly(ref('app-title')))
        provide('inlineFn', () => 'from-app')
        provide('bag', {
          version: 1,
          ping() { return 'pong' },
          calc: () => 42
        })
        </script>
      `,
      'components/PropProvider.vue': `
        <template><view><slot /></view></template>
        <script setup lang="ts">
        import { computed, provide, reactive, toRef } from 'vue'
        const props = defineProps<{ amount: number; step: number }>()
        const localState = reactive({ count: 3 })
        provide('propVal', props.amount)
        provide('propStep', toRef(props, 'step'))
        provide('propDouble', computed(() => props.amount * 2))
        provide('stateCount', toRef(localState, 'count'))
        </script>
      `,
      'components/PropConsumer.vue': `
        <template>
          <view>
            <text class="val">{{ display }}</text>
            <button class="safe" @tap="safeAttempt">safe</button>
          </view>
        </template>
        <script setup lang="ts">
        import { computed, inject, isReadonly, ref } from 'vue'
        const roConfig = inject('roConfig', () => ({ nested: { limit: 1 }, tags: [] as string[] }), true)
        const propStep = inject('propStep', ref(1))
        const propDouble = inject('propDouble', ref(0))
        const inlineCount = inject('inlineCount', ref(0))

        const display = computed(() => roConfig.nested.limit + ':' + propStep.value + ':' + propDouble.value + ':' + inlineCount.value)

        function safeAttempt() {
          if (!isReadonly(roConfig)) {
            roConfig.nested.limit = 99
            roConfig.tags.push('mutated')
            Object.assign(roConfig.nested, { limit: 88 })
          }
          !isReadonly(propStep) && (propStep.value = 50)
          if (isReadonly(propDouble)) return
          propDouble.value += 1
        }
        </script>
      `,
      'pages/index.vue': `
        <template>
          <PropProvider :amount="6" :step="2">
            <PropConsumer />
          </PropProvider>
        </template>
        <script setup lang="ts">
        import PropProvider from '../components/PropProvider.vue'
        import PropConsumer from '../components/PropConsumer.vue'
        </script>
      `
    })

    expect(result.errors).toEqual([])
    const runtimeCache = new Map<string, { exports: unknown }>()
    const appReg = await loadWeChatRegistration(output, 'app', 'App', runtimeCache)
    runWeChatLifecycle(appReg.options, 'onLaunch')

    const providerReg = await loadWeChatRegistration(output, 'components/PropProvider', 'Component', runtimeCache)
    const consumerReg = await loadWeChatRegistration(output, 'components/PropConsumer', 'Component', runtimeCache)
    const provider = createWeChatInstance(providerReg.options, { amount: 6, step: 2 })
    runWeChatLifecycle(provider, 'created')
    runWeChatLifecycle(provider, 'attached')

    const consumer = createWeChatInstance(consumerReg.options)
    runWeChatLifecycle(consumer, 'created')
    runWeChatLifecycle(consumer, 'attached')
    const unlink = linkWeChatRelations(consumer, [provider])
    await flushWeChatWatchers()

    expect(consumer.viewData.display).toBe('5:2:12:10')
    dispatchWeChatEvent(consumer, consumerReg.wxml, '.safe', 'tap')
    await flushWeChatWatchers()
    expect(consumer.viewData.display).toBe('5:2:12:10')
    unlink()

    // 错误分支 1：通过辅助函数间接修改只读注入对象成员（无 isReadonly 守卫）
    const unguardedIndirect = await createProject({
      'app.vue': `
        <script setup lang="ts">
        import { provide, readonly } from 'vue'
        provide('ro', readonly({ nested: { count: 1 }, list: [1] }))
        </script>
      `,
      'pages/index.vue': `
        <template><button @tap="run">bad</button></template>
        <script setup lang="ts">
        import { inject } from 'vue'
        const ro = inject('ro', { nested: { count: 0 }, list: [0] })
        function helper(bag: { nested: { count: number }; list: number[] }) {
          const alias = bag
          alias.list.push(2)
          Object.assign(alias.nested, { count: 3 })
        }
        const run = () => helper(ro)
        </script>
      `
    })
    expect(unguardedIndirect.result.errors.length).toBeGreaterThan(0)

    // 错误分支 2：页面中使用组件 props provide
    const pagePropProvide = await createProject({
      'pages/index.vue': `
        <template><view /></template>
        <script setup lang="ts">
        import { provide } from 'vue'
        const props = defineProps<{ id: string }>()
        provide('id', props.id)
        </script>
      `
    })
    expect(pagePropProvide.result.errors[0]?.message).toContain('页面和 app.vue 没有原生组件 props')
  })

  it('覆盖 PackageSfcResolver exports/通配符/barrel/循环保护与模板导入修改全部分支', async () => {
    const pkgRoot = await mkdtemp(join(tmpdir(), 'fmp-pkg-resolver-'))
    tempDirs.push(pkgRoot)
    const appDir = join(pkgRoot, 'app')
    const nmDir = join(pkgRoot, 'node_modules')
    await mkdir(join(appDir, 'src'), { recursive: true })
    const importer = join(appDir, 'src/page.vue')
    await writeFile(importer, '<template><view /></template>')

    const uiPkg = join(nmDir, '@demo/ui')
    await mkdir(join(uiPkg, 'src/badge'), { recursive: true })
    await mkdir(join(uiPkg, 'src/sub'), { recursive: true })
    await writeFile(
      join(uiPkg, 'package.json'),
      JSON.stringify({
        name: '@demo/ui',
        exports: {
          '.': [{ browser: './src/web.ts' }, './src/index.ts'],
          './*': {
            fuckmp: './src/*/Comp.vue',
            default: null
          },
          './escape': '../outside.vue'
        }
      })
    )
    await writeFile(join(uiPkg, 'src/badge/Comp.vue'), '<template><text>badge</text></template>')
    await writeFile(join(uiPkg, 'src/Card.vue'), '<template><view>card</view></template>')
    await writeFile(join(uiPkg, 'src/Box.vue'), '<template><view>box</view></template>')
    await writeFile(join(uiPkg, 'src/sub/Pill.vue'), '<template><view>pill</view></template>')
    await writeFile(join(uiPkg, 'src/sub/index.ts'), `export { default as Pill } from './Pill.vue'\nexport * from './cycle-a'`)
    await writeFile(join(uiPkg, 'src/sub/cycle-a.ts'), `export * from './cycle-b'`)
    await writeFile(join(uiPkg, 'src/sub/cycle-b.ts'), `export * from './cycle-a'`)
    await writeFile(
      join(uiPkg, 'src/index.ts'),
      `import Box from './Box.vue'
       export { default as Card } from './Card.vue'
       export { Box }
       export * from './sub/index'
       export const NOT_SFC = 1
       export default Box`
    )

    const legacyPkg = join(nmDir, 'legacy-sfc')
    await mkdir(legacyPkg, { recursive: true })
    await writeFile(
      join(legacyPkg, 'package.json'),
      JSON.stringify({
        name: 'legacy-sfc',
        vue: './Legacy.vue'
      })
    )
    await writeFile(join(legacyPkg, 'Legacy.vue'), '<template><view>legacy</view></template>')

    const resolver = new PackageSfcResolver()
    expect(resolver.hasPackage('@demo/ui', importer)).toBe(true)
    expect(resolver.hasPackage('missing-pkg', importer)).toBe(false)
    expect(resolver.hasPackage('./relative', importer)).toBe(false)

    expect(resolver.resolve('@demo/ui/badge', 'default', importer)).toBe(join(uiPkg, 'src/badge/Comp.vue'))
    expect(resolver.resolve('@demo/ui/badge', 'NamedOnVue', importer)).toBeUndefined()
    expect(resolver.resolve('@demo/ui', 'Card', importer)).toBe(join(uiPkg, 'src/Card.vue'))
    expect(resolver.resolve('@demo/ui', 'Box', importer)).toBe(join(uiPkg, 'src/Box.vue'))
    expect(resolver.resolve('@demo/ui', 'default', importer)).toBe(join(uiPkg, 'src/Box.vue'))
    expect(resolver.resolve('@demo/ui', 'Pill', importer)).toBe(join(uiPkg, 'src/sub/Pill.vue'))
    expect(resolver.resolve('@demo/ui', 'NOT_SFC', importer)).toBeUndefined()
    expect(resolver.resolve('@demo/ui', 'NonExistent', importer)).toBeUndefined()
    expect(resolver.resolve('@demo/ui/escape', 'default', importer)).toBeUndefined()
    expect(resolver.resolve('legacy-sfc', 'default', importer)).toBe(join(legacyPkg, 'Legacy.vue'))

    for (const mutationStmt of [
      'CFG.max++',
      'delete CFG.opt',
      '([CFG.list[0]] = [9])',
      '({ max: CFG.max } = { max: 9 })',
      'const alias = CFG.list; alias.push(3)',
      'Object.assign(CFG, { max: 8 })',
      "Reflect.set(CFG, 'max', 8)"
    ]) {
      const check = await createProject({
        'shared/cfg.ts': `export const CFG: { max: number; opt?: number; list: number[] } = { max: 5, opt: 1, list: [1] }`,
        'pages/index.vue': `
          <template><text>{{ CFG.max }}</text></template>
          <script setup lang="ts">
          import { CFG } from '../shared/cfg'
          function bad() {
            ${mutationStmt}
          }
          void bad
          </script>
        `
      })
      expect(check.result.errors[0]?.message, mutationStmt).toContain('不能修改模板读取的导入值 CFG')
    }

    const eventImportBind = await createProject({
      'shared/fn.ts': `export const handlers = { tap() {} }`,
      'pages/index.vue': `
        <template><button @tap="handlers.tap">go</button></template>
        <script setup lang="ts">
        import { handlers } from '../shared/fn'
        </script>
      `
    })
    expect(eventImportBind.result.errors[0]?.message).toContain('原生模板事件不能直接绑定导入值 handlers 的成员')
  })
})
