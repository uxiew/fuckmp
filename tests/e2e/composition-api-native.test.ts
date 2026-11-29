/**
 * Vue 3.5 Composition API 原生映射端到端与 Node VM 运行期验证测试：
 * - watch / watchEffect / watchPostEffect / watchSyncEffect / onWatcherCleanup / stop / onUnload / detached / observers
 * - 静态父子组件范围的 provide / inject（含默认值与响应式透传）
 * - 跨文件本地 composable 模块静态展开
 * - shallowRef / toRef / toRefs / readonly / unref / toValue / isRef / markRaw / toRaw / nextTick
 * - 不支持 Composition API 的显式 warning 降级边界
 */

import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import {
  createWeChatInstance,
  dispatchWeChatEvent,
  loadWeChatRegistration,
  runWeChatLifecycle
} from '../helpers/native-wechat.js'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function createTempProject(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'fuckmp-composition-api-'))
  dirs.push(root)
  const src = join(root, 'src')
  const output = join(root, 'dist')

  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(src, relPath)
    await mkdir(dirname(absPath), { recursive: true })
    await writeFile(absPath, content, 'utf8')
  }

  const compiler = new Vue3MiniprogramCompiler({
    input: src,
    output,
    appId: 'wx1234567890abcdef'
  })
  const result = await compiler.compile()
  return { root, src, output, result }
}

describe('Vue 3.5 Composition API 原生映射与运行期契约', () => {
  it('watch 支持 ref/reactive/多源/immediate/once/onWatcherCleanup/stop 并在 onUnload 自动停止', async () => {
    const { result, output } = await createTempProject({
      'pages/watch/index.vue': `
        <template>
          <button id="inc" @click="inc">inc</button>
          <button id="rename" @click="rename">rename</button>
          <button id="halt" @click="halt">halt</button>
        </template>
        <script setup lang="ts">
        import { ref, reactive, watch, onWatcherCleanup } from 'vue'

        const count = ref(1)
        const state = reactive({ label: 'a' })
        const log = ref<string[]>([])
        const onceCount = ref(0)
        const cleanups = ref(0)

        const stopCount = watch(count, (next, prev) => {
          log.value = [...log.value, String(prev) + '->' + String(next)]
          onWatcherCleanup(() => {
            cleanups.value += 1
          })
        }, { immediate: true })

        watch(count, () => {
          onceCount.value += 1
        }, { once: true })

        watch([count, () => state.label], ([nextCount, nextLabel], [oldCount, oldLabel]) => {
          log.value = [...log.value, 'multi:' + String(oldCount) + ':' + String(oldLabel) + '->' + String(nextCount) + ':' + String(nextLabel)]
        })

        function inc() { count.value += 1 }
        function rename() { state.label = 'b' }
        function halt() { stopCount() }
        </script>
      `
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const { options, wxml, js } = await loadWeChatRegistration(output, 'pages/watch/index', 'Page')
    expect(js).not.toContain('watch(count')
    expect(js).toContain('_initWatchers')
    expect(js).toContain('_stopAllWatchers')
    expect(js).not.toContain('function attachNativeWatchers')
    expect(await readFile(join(output, 'runtime-injection.js'), 'utf8')).toContain('function attachNativeWatchers')

    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')

    // immediate: true 在 onLoad 时触发一次
    expect(instance.data.log).toEqual(['undefined->1'])
    expect(instance.data.onceCount).toBe(0)
    expect(instance.data.cleanups).toBe(0)

    // 第一次变更：触发 count watcher（先执行旧 cleanup）、once watcher、多源 watcher
    dispatchWeChatEvent(instance, wxml, '#inc', 'tap')
    expect(instance.data.count).toBe(2)
    expect(instance.data.cleanups).toBe(1)
    expect(instance.data.onceCount).toBe(1)
    expect(instance.data.log).toContain('1->2')
    expect(instance.data.log).toContain('multi:1:a->2:a')

    // 第二次变更：once watcher 不再触发；cleanup 再次执行
    dispatchWeChatEvent(instance, wxml, '#inc', 'tap')
    expect(instance.data.onceCount).toBe(1)
    expect(instance.data.cleanups).toBe(2)

    // reactive 字段变更：触发多源 watcher
    dispatchWeChatEvent(instance, wxml, '#rename', 'tap')
    expect(instance.data.log).toContain('multi:3:a->3:b')

    // 调用 stop 句柄：立刻执行 cleanup 且后续 count 变更不再触发 stopCount
    dispatchWeChatEvent(instance, wxml, '#halt', 'tap')
    expect(instance.data.cleanups).toBe(3)
    const logLenAfterStop = instance.data.log.length
    dispatchWeChatEvent(instance, wxml, '#inc', 'tap')
    expect(instance.data.log.slice(logLenAfterStop)).not.toContain('3->4')
    expect(instance.data.log.slice(logLenAfterStop)).toContain('multi:3:b->4:b')

    // onUnload 停止剩余全部 watcher
    runWeChatLifecycle(instance, 'onUnload')
    const logLenAfterUnload = instance.data.log.length
    dispatchWeChatEvent(instance, wxml, '#inc', 'tap')
    expect(instance.data.log.length).toBe(logLenAfterUnload)
  })

  it('watchEffect 与组件 props watch 会映射到 setData/observers 并在 detached 自动清理', async () => {
    const { result, output } = await createTempProject({
      'components/PropWatcher.vue': `
        <template>
          <button id="bump" @click="bump">{{ summary }}</button>
        </template>
        <script setup lang="ts">
        import { ref, computed, watch, watchEffect } from 'vue'

        const props = defineProps<{ title: string }>()
        const count = ref(1)
        const double = computed(() => count.value * 2)
        const summary = ref('')
        const propHistory = ref<string[]>([])
        const disposed = ref(0)

        watchEffect((onCleanup) => {
          summary.value = props.title + ':' + String(double.value)
          onCleanup(() => {
            disposed.value += 1
          })
        })

        watch(() => props.title, (next, prev) => {
          propHistory.value = [...propHistory.value, String(prev) + '->' + String(next)]
        })

        function bump() { count.value += 1 }
        </script>
      `
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const { options, wxml } = await loadWeChatRegistration(output, 'components/PropWatcher', 'Component')
    expect(typeof options.observers?.title).toBe('function')

    const instance = createWeChatInstance(options, { title: 'init' })
    runWeChatLifecycle(instance, 'attached')

    expect(instance.data.summary).toBe('init:2')
    expect(instance.data.disposed).toBe(0)

    dispatchWeChatEvent(instance, wxml, '#bump', 'tap')
    expect(instance.data.summary).toBe('init:4')
    expect(instance.data.disposed).toBe(1)

    // 模拟微信小程序父组件更新 prop 触发 observers.title
    instance.properties.title = 'updated'
    instance.data.title = 'updated'
    options.observers.title.call(instance)
    expect(instance.data.summary).toBe('updated:4')
    expect(instance.data.propHistory).toEqual(['init->updated'])

    // detached 自动停止并执行 cleanup
    runWeChatLifecycle(instance, 'detached')
    expect(instance.data.disposed).toBe(3)
  })

  it('支持跨文件本地 composable 模块静态展开并拒绝第三方包 composable', async () => {
    const { result, output } = await createTempProject({
      'composables/useCounter.ts': `
        import { shallowRef, reactive, computed } from 'vue'

        export function useCounter(seed: number) {
          const count = shallowRef(seed)
          const meta = reactive({ steps: 0 })
          const doubled = computed(() => count.value * 2)
          const add = (delta: number) => {
            count.value += delta
            meta.steps += 1
          }
          return { count, meta, doubled, add }
        }
      `,
      'pages/composable/index.vue': `
        <template>
          <button id="addA" @click="addA(3)">{{ a }}:{{ doubleA }}</button>
          <button id="addB" @click="addB(5)">{{ b }}:{{ doubleB }}</button>
        </template>
        <script setup lang="ts">
        import { useCounter } from '../../composables/useCounter'

        const { count: a, doubled: doubleA, add: addA } = useCounter(2)
        const { count: b, doubled: doubleB, add: addB } = useCounter(10)
        </script>
      `
    })

    expect(result.errors).toEqual([])
    const { options, wxml, js } = await loadWeChatRegistration(output, 'pages/composable/index', 'Page')
    expect(js).not.toContain('useCounter')

    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    expect(instance.data.a).toBe(2)
    expect(instance.data.doubleA).toBe(4)
    expect(instance.data.b).toBe(10)
    expect(instance.data.doubleB).toBe(20)

    dispatchWeChatEvent(instance, wxml, '#addA', 'tap')
    expect(instance.data.a).toBe(5)
    expect(instance.data.doubleA).toBe(10)
    expect(instance.data.b).toBe(10)

    dispatchWeChatEvent(instance, wxml, '#addB', 'tap')
    expect(instance.data.b).toBe(15)
    expect(instance.data.doubleB).toBe(30)

    // 第三方包 composable 必须报错而不是静默忽略
    const bad = await createTempProject({
      'pages/bad/index.vue': `
        <template><view>{{ x }}</view></template>
        <script setup lang="ts">
        import { useExternal } from '@vueuse/core'
        const { x } = useExternal()
        </script>
      `
    })
    expect(bad.result.errors.some(err => err.message.includes('无法静态编译 composable'))).toBe(true)
  })

  it('支持 shallowRef/toRef/toRefs/readonly/unref/toValue/isRef/markRaw/toRaw/nextTick 原生映射', async () => {
    const { result, output } = await createTempProject({
      'pages/helpers/index.vue': `
        <template>
          <button id="run" @click="run">{{ count }}:{{ name }}:{{ roCount }}</button>
        </template>
        <script setup lang="ts">
        import {
          shallowRef,
          reactive,
          toRef,
          toRefs,
          readonly,
          unref,
          toValue,
          isRef,
          markRaw,
          toRaw,
          nextTick
        } from 'vue'

        const count = shallowRef(1)
        const state = reactive({ name: 'alice', score: 10 })
        const { name, score } = toRefs(state)
        const doubleScore = toRef(() => state.score * 2)
        const roCount = readonly(count)
        const rawConfig = markRaw({ tag: 'v1' })
        const checks = shallowRef('')

        function run() {
          score.value = 25
          name.value = 'bob'
          count.value = unref(count) + toValue(() => 2)
          const rawVal = toRaw(count)
          const flag = isRef(count) && !isRef(state)
          nextTick(() => {
            checks.value = String(flag) + ':' + String(rawVal) + ':' + String(doubleScore.value) + ':' + rawConfig.tag
          })
        }
        </script>
      `
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const { options, wxml, js } = await loadWeChatRegistration(output, 'pages/helpers/index', 'Page')
    expect(js).not.toContain('shallowRef(')
    expect(js).not.toContain('toRefs(')
    expect(js).not.toContain('toRef(')
    expect(js).toContain('wx.nextTick')

    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    expect(instance.data.count).toBe(1)
    expect(instance.data.name).toBe('alice')
    expect(instance.data.roCount).toBe(1)

    // Node VM 中无 wx.nextTick 时自动回退到 Promise.resolve().then(...)
    dispatchWeChatEvent(instance, wxml, '#run', 'tap')
    await Promise.resolve()

    expect(instance.data.state.score).toBe(25)
    expect(instance.data.state.name).toBe('bob')
    expect(instance.data.name).toBe('bob')
    expect(instance.data.count).toBe(3)
    expect(instance.data.roCount).toBe(3)
    expect(instance.data.checks).toBe('true:3:50:v1')
  })

  it('静态父子组件 provide/inject 支持响应式更新与默认值回退', async () => {
    const { result, output } = await createTempProject({
      'components/ThemedBox.vue': `
        <template>
          <button id="read" @click="read">{{ theme }}:{{ label }}</button>
        </template>
        <script setup lang="ts">
        import { ref, inject } from 'vue'

        const theme = inject('theme', 'light')
        const label = ref('')
        const initial = ref(theme + '!')
        const dashed = inject('theme-mode', 'auto')
        const underscored = inject('theme_mode', 'default')
        const raw = inject('raw')
        function read() {
          label.value = 'used:' + theme
        }
        </script>
      `,
      'pages/host/index.vue': `
        <template>
          <view>
            <ThemedBox v-if="1 > 0" />
          </view>
        </template>
        <script setup lang="ts">
        import { ref, provide } from 'vue'
        import ThemedBox from '../../components/ThemedBox.vue'

        const theme = ref('dark')
        provide('theme', theme)
        provide('theme-mode', 'contrast')
        provide('theme_mode', 'automatic')
        </script>
      `
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const parent = await loadWeChatRegistration(output, 'pages/host/index', 'Page')
    expect(parent.wxml).toContain('__inject_theme="{{theme}}"')
    expect(parent.wxml).toContain('__inject_theme_2d_mode="contrast"')
    expect(parent.wxml).toContain('__inject_theme_5f_mode="automatic"')
    expect(await readFile(join(output, 'runtime-injection.js'), 'utf8')).not.toContain('function attachNativeWatchers')

    const child = await loadWeChatRegistration(output, 'components/ThemedBox', 'Component')
    expect(child.options.properties.__inject_raw.type).toBeNull()

    // 传入父组件 provide 值
    const withParent = createWeChatInstance(child.options, { __inject_theme: 'dark', __inject_raw: 42 })
    runWeChatLifecycle(withParent, 'attached')
    expect(withParent.data.theme).toBe('dark')
    expect(withParent.data.initial).toBe('dark!')
    expect(withParent.data.raw).toBe(42)
    dispatchWeChatEvent(withParent, child.wxml, '#read', 'tap')
    expect(withParent.data.label).toBe('used:dark')

    // 模拟父组件更新 theme
    withParent.properties.__inject_theme = 'solarized'
    child.options.observers.__inject_theme.call(withParent)
    expect(withParent.data.theme).toBe('solarized')

    // 未传入时回退到 inject 默认值
    const withDefault = createWeChatInstance(child.options)
    runWeChatLifecycle(withDefault, 'attached')
    expect(withDefault.data.theme).toBe('light')
    expect(withDefault.data.initial).toBe('light!')
    expect(withDefault.data.dashed).toBe('auto')
    expect(withDefault.data.underscored).toBe('default')
  })

  it('拒绝与依赖注入属性命名空间冲突的用户 prop', async () => {
    const { result } = await createTempProject({
      'components/Conflict.vue': `<template><view /></template>
        <script setup lang="ts">
        defineProps<{ __inject_theme: string }>()
        </script>`
    })

    expect(result.errors.map(error => error.message).join('\n')).toContain('属性 __inject_theme 使用了保留的 provide/inject 前缀')
  })

  it('对不支持的 Composition API 输出显式 warning 而不污染原生 data', async () => {
    const { result, output } = await createTempProject({
      'pages/unsupported/index.vue': `
        <template>
          <view>{{ ok }}</view>
        </template>
        <script setup lang="ts">
        import {
          ref,
          shallowReactive,
          customRef,
          effectScope,
          getCurrentInstance,
          useSlots,
          useAttrs,
          onErrorCaptured,
          inject
        } from 'vue'

        const ok = ref('yes')
        const sr = shallowReactive({ a: 1 })
        const cr = customRef((track, trigger) => ({ get() { track(); return 1 }, set() { trigger() } }))
        const scope = effectScope()
        const inst = getCurrentInstance()
        const slots = useSlots()
        const attrs = useAttrs()
        const pageInjected = inject('theme', 'light')
        onErrorCaptured(() => false)
        </script>
      `
    })

    expect(result.errors).toEqual([])
    const warningMessages = result.warnings.map(w => w.message)
    expect(warningMessages.some(m => m.includes('shallowReactive'))).toBe(true)
    expect(warningMessages.some(m => m.includes('customRef'))).toBe(true)
    expect(warningMessages.some(m => m.includes('effectScope'))).toBe(true)
    expect(warningMessages.some(m => m.includes('getCurrentInstance'))).toBe(true)
    expect(warningMessages.some(m => m.includes('useSlots'))).toBe(true)
    expect(warningMessages.some(m => m.includes('useAttrs'))).toBe(true)
    expect(warningMessages.some(m => m.includes('onErrorCaptured'))).toBe(true)
    expect(warningMessages.some(m => m.includes('provide/inject 降级'))).toBe(true)
    for (const warning of result.warnings.filter(w => /Composition API 降级|provide\/inject 降级/.test(w.message))) {
      expect(warning.file).toContain('pages/unsupported/index.vue')
      expect(warning.line).toBeGreaterThan(0)
    }

    const { options } = await loadWeChatRegistration(output, 'pages/unsupported/index', 'Page')
    expect(options.data).toEqual({ ok: 'yes' })
  })
})
