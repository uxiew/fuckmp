/**
 * 原生级运行时与编译产物性能基准测试
 * 同时验证 Proxy 响应式开销与真实编译产物 Page / Component 的零冗余挂载 setData、同帧合并及路径级剪枝性能
 */

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterEach, describe, expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import {
  createWeChatInstance,
  dispatchWeChatEvent,
  flushWeChatWatchers,
  loadWeChatRegistration,
  runWeChatLifecycle
} from '../helpers/native-wechat.js'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function compileTempApp(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'fuckmp-perf-bench-'))
  tempDirs.push(root)
  const input = join(root, 'src')
  const output = join(root, 'dist')
  for (const [file, content] of Object.entries(files)) {
    const fullPath = join(input, file)
    await mkdir(dirname(fullPath), { recursive: true })
    await writeFile(fullPath, content, 'utf8')
  }
  const result = await new Vue3MiniprogramCompiler({ input, output, appId: 'test-app-id' }).compile()
  expect(result.errors).toEqual([])
  return output
}

describe('响应式系统与原生编译产物性能基准测试', () => {
  describe('真实编译产物媲美手写原生 setData 契约与吞吐基准', () => {
    it('Page 与 Component 在挂载、同帧批量写入、路径折叠与重复赋值剪枝下严格维持最小 setData 调用', async () => {
      const output = await compileTempApp({
        'pages/index.vue': `<template>
  <view class="page">
    <text>{{ count }} - {{ doubled }} - {{ form.user.name }}</text>
    <CounterCard :step="2" />
    <button id="burst" @tap="runBurst">Burst</button>
    <button id="noop" @tap="runNoop">Noop</button>
  </view>
</template>
<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import CounterCard from '../components/CounterCard.vue'

const count = ref(10)
const active = ref(false)
const form = reactive({ user: { name: 'Alice', visits: 1 }, tags: ['a', 'b'] })
let plainCount = 5
const doubled = computed(() => count.value * 2)

function runBurst() {
  for (let i = 1; i <= 50; i++) {
    count.value = 10 + i
    form.user.visits = 1 + i
  }
  active.value = true
  plainCount = 99
}

function runNoop() {
  // 对已经是当前值的响应式 ref / reactive / 可写绑定赋值不得触发任何跨线程 setData
  count.value = count.value
  active.value = active.value
  form.user.visits = form.user.visits
  plainCount = plainCount
}
</script>`,
        'components/CounterCard.vue': `<template>
  <view class="card">{{ localCount }} / {{ total }}</view>
</template>
<script setup lang="ts">
import { computed, reactive, ref } from 'vue'

const props = withDefaults(defineProps<{ step?: number }>(), { step: 1 })
const localCount = ref(3)
const meta = reactive({ ready: true, label: 'ok' })
const total = computed(() => localCount.value + props.step + (meta.ready ? 1 : 0))
</script>`
      })

      const runtimeCache = new Map<string, { exports: unknown }>()
      const pageReg = await loadWeChatRegistration(output, 'pages/index', 'Page', runtimeCache)
      const compReg = await loadWeChatRegistration(output, 'components/CounterCard', 'Component', runtimeCache)

      const page = createWeChatInstance(pageReg.options)
      const rawPageSetData = page.setData
      runWeChatLifecycle(page, 'onLoad')
      await flushWeChatWatchers()

      // 挂载期多个 ref / reactive / writableData / computed 必须合并为最多 1 次微任务 setData
      expect(page.viewData.count).toBe(10)
      expect(page.viewData.active).toBe(false)
      expect(page.viewData.plainCount).toBe(5)
      expect(page.viewData.doubled).toBe(20)
      expect(rawPageSetData).toHaveBeenCalledTimes(1)

      const comp = createWeChatInstance(compReg.options, { step: 2 })
      const rawCompSetData = comp.setData
      runWeChatLifecycle(comp, 'attached')
      await flushWeChatWatchers()
      expect(comp.viewData.localCount).toBe(3)
      expect(comp.viewData.total).toBe(6)
      expect(rawCompSetData).toHaveBeenCalledTimes(1)

      // 同帧 100+ 次连续写入必须合并为单次最小路径 setData（符合微信 <= 20 calls/s 体验评分规范）
      rawPageSetData.mockClear()
      dispatchWeChatEvent(page, pageReg.wxml, '#burst', 'tap')
      await flushWeChatWatchers()
      expect(rawPageSetData).toHaveBeenCalledTimes(1)
      expect(rawPageSetData.mock.calls[0]![0]).toEqual({
        count: 60,
        'form.user.visits': 51,
        active: true,
        plainCount: 99,
        doubled: 120
      })

      // 写入未变更值必须被 Object.is 短路，0 次跨线程调用
      rawPageSetData.mockClear()
      dispatchWeChatEvent(page, pageReg.wxml, '#noop', 'tap')
      await flushWeChatWatchers()
      expect(rawPageSetData).toHaveBeenCalledTimes(0)
    })

    it('编译后 Page 在 5000 次高频状态更新与嵌套路径写回下保持毫秒级原生级吞吐', async () => {
      const output = await compileTempApp({
        'pages/perf.vue': `<template>
  <view>{{ tick }} - {{ doubled }} - {{ metrics.nested.score }}</view>
</template>
<script setup lang="ts">
import { computed, reactive, ref } from 'vue'

const tick = ref(0)
const metrics = reactive({ nested: { score: 0 } })
const doubled = computed(() => tick.value * 2)

function stepOnce(next: number) {
  tick.value = next
  metrics.nested.score = next + 1
}
</script>`
      })

      const { options } = await loadWeChatRegistration(output, 'pages/perf', 'Page')
      const page = createWeChatInstance(options)
      const rawSetData = page.setData
      runWeChatLifecycle(page, 'onLoad')
      await flushWeChatWatchers()
      rawSetData.mockClear()

      const iterations = 5000
      const start = performance.now()
      for (let i = 1; i <= iterations; i++) {
        page.stepOnce(i)
      }
      await flushWeChatWatchers()
      const elapsed = performance.now() - start

      expect(page.viewData.tick).toBe(iterations)
      expect(page.viewData.doubled).toBe(iterations * 2)
      expect(page.viewData.metrics.nested.score).toBe(iterations + 1)
      // 同一事件循环内 5000 次更新应合并为 1 次真实底层 setData 调用
      expect(rawSetData).toHaveBeenCalledTimes(1)
      expect(elapsed).toBeLessThan(150)
    })
  })

  describe('Proxy 响应式系统底层微基准', () => {
    it('应该在大量 ref 操作中保持高性能', () => {
      const createProxyRef = (value: number) => {
        const target = { _value: value, _isRef: true }
        return new Proxy(target, {
          get(t, prop) {
            if (prop === 'value') return t._value
            return t[prop as keyof typeof t]
          },
          set(t, prop, newValue: number) {
            if (prop === 'value') {
              t._value = newValue
              return true
            }
            return false
          }
        })
      }

      const operationCount = 10000
      const refs = Array.from({ length: 100 }, (_, i) => createProxyRef(i))
      const startTime = performance.now()

      for (let i = 0; i < operationCount; i++) {
        const item = refs[i % refs.length]!
        item.value = item.value + 1
      }

      const duration = performance.now() - startTime
      expect(duration).toBeLessThan(100)
    })

    it('应该在大量 reactive 与深度嵌套操作中保持高性能', () => {
      const createDeepProxy = <T extends object>(target: T, depth = 0): T => {
        if (depth > 10 || !target || typeof target !== 'object') return target
        return new Proxy(target, {
          get(t, prop) {
            const value = Reflect.get(t, prop)
            if (value && typeof value === 'object') {
              return createDeepProxy(value as object, depth + 1)
            }
            return value
          },
          set(t, prop, newValue) {
            return Reflect.set(t, prop, newValue)
          }
        })
      }

      const deepObject = createDeepProxy({
        level1: { level2: { level3: { level4: { level5: { count: 0, data: [] as number[] } } } } }
      })

      const operationCount = 1000
      const startTime = performance.now()
      for (let i = 0; i < operationCount; i++) {
        deepObject.level1.level2.level3.level4.level5.count++
        deepObject.level1.level2.level3.level4.level5.data.push(i)
      }
      const duration = performance.now() - startTime

      expect(deepObject.level1.level2.level3.level4.level5.count).toBe(operationCount)
      expect(deepObject.level1.level2.level3.level4.level5.data.length).toBe(operationCount)
      expect(duration).toBeLessThan(150)
    })
  })
})
