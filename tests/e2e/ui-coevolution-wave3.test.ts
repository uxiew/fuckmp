/**
 * Wave 3 双仓协同演进编译器增强端到端测试：
 * 1. fuckmp 生态源码包导出的静态 composable（含包内 barrel re-export、静态标量默认参数、定时器与跨页共享状态）及非 fuckmp 第三方包拦截
 * 2. 模板表达式自底向上 AST WXS 方法降级（.slice / .join / .trim 链式调用与复杂接收者，纯 ES5 无正则字面量 helpers.wxs）
 * 3. 原生 <picker-view v-model> 多列索引数组 value + bindchange 写回（不再误判为自定义组件）
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'

describe('Wave 3 编译器协同增强', () => {
  const tempRoots: string[] = []

  afterEach(async () => {
    while (tempRoots.length > 0) {
      const dir = tempRoots.pop()!
      await rm(dir, { recursive: true, force: true })
    }
  })

  async function writeProject(files: Record<string, string>) {
    const root = await mkdtemp(join(tmpdir(), 'fmp-wave3-'))
    tempRoots.push(root)
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = join(root, relPath)
      await mkdir(dirname(fullPath), { recursive: true })
      await writeFile(fullPath, content, 'utf8')
    }
    return root
  }

  it('支持从 fuckmp 生态源码包静态展开带标量默认参数与定时器的 composable，并拦截非 fuckmp 第三方包', async () => {
    const root = await writeProject({
      'node_modules/fuckmp-ui-mock/package.json': JSON.stringify({
        name: 'fuckmp-ui-mock',
        version: '0.1.0-beta.1',
        type: 'module',
        peerDependencies: { fuckmp: '>=0.1.0-beta.0 <1.0.0' },
        exports: {
          './message/composable': {
            types: './src/message/index.ts',
            fuckmp: './src/message/index.ts'
          }
        }
      }, null, 2),
      'node_modules/fuckmp-ui-mock/src/message/types.ts': "export type MessageType = 'info' | 'success' | 'warning' | 'error'\n",
      'node_modules/fuckmp-ui-mock/src/message/use-message.ts': `
        import { onUnmounted, ref } from 'vue'
        import type { MessageType } from './types'

        const globalTriggered = ref(0)

        export function useMessage(defaultDuration = 1800, prefix = '[提示] ') {
          const messageShow = ref(false)
          const messageType = ref<MessageType>('info')
          const messageContent = ref('')
          const messageSeq = ref(0)

          function openMessage(nextType: MessageType, text: string, customDuration?: number) {
            const nextSeq = messageSeq.value + 1
            messageSeq.value = nextSeq
            messageType.value = nextType
            messageContent.value = prefix + text
            messageShow.value = true
            globalTriggered.value = globalTriggered.value + 1
            const wait = typeof customDuration === 'number' ? customDuration : defaultDuration
            if (wait > 0) {
              setTimeout(() => {
                if (messageSeq.value === nextSeq) {
                  messageShow.value = false
                }
              }, wait)
            }
          }

          function success(text: string) {
            openMessage('success', text)
          }

          function hideMessage() {
            messageSeq.value = messageSeq.value + 1
            messageShow.value = false
          }

          onUnmounted(() => {
            messageSeq.value = messageSeq.value + 1
            messageShow.value = false
          })

          return {
            messageShow,
            messageType,
            messageContent,
            globalTriggered,
            openMessage,
            success,
            hideMessage
          }
        }
      `,
      'node_modules/fuckmp-ui-mock/src/message/index.ts': `
        export { useMessage } from './use-message'
      `,
      'src/pages/index.vue': `
        <template>
          <view>
            <text>{{ messageType }}:{{ messageContent }}:{{ globalTriggered }}</text>
          </view>
        </template>
        <script setup lang="ts">
        import { useMessage } from 'fuckmp-ui-mock/message/composable'

        const { messageShow, messageType, messageContent, globalTriggered, success, hideMessage } = useMessage(60)
        </script>
      `
    })

    const compiler = new Vue3MiniprogramCompiler({
      input: join(root, 'src'),
      output: join(root, 'dist'),
      appId: 'touristappid'
    })
    const result = await compiler.compile()
    expect(result.errors).toEqual([])

    const pagePath = join(root, 'dist/pages/index.js')
    const pageCode = await readFile(pagePath, 'utf8')
    const runtimeRel = pageCode.match(/\(['"]([^'"]*runtime-injection\.js)['"]\)/)?.[1]
    expect(runtimeRel).toBeTruthy()
    const runtimeCode = await readFile(resolve(dirname(pagePath), runtimeRel!), 'utf8')
    expect(pageCode).not.toMatch(/require\([^)]*fuckmp-ui-mock/)
    expect(pageCode).toContain('sharedKey: "fuckmp-ui-mock/src/message/use-message.ts:globalTriggered"')

    let pageOpts: Record<string, unknown> | undefined
    const timers: Array<{ fn: () => void; ms: number }> = []
    const runtimeMod = { exports: {} }
    const vm = createContext({
      console,
      module: runtimeMod,
      setTimeout: (fn: () => void, ms: number) => {
        timers.push({ fn, ms })
        return timers.length
      },
      clearTimeout: () => {},
      Page: (opts: Record<string, unknown>) => {
        pageOpts = opts
      },
      wx: { nextTick: (cb: () => void) => queueMicrotask(cb) },
      require: (id: string) => {
        if (id.endsWith('runtime-injection.js')) return runtimeMod.exports
        throw new Error(`Unexpected require: ${id}`)
      }
    })
    runInContext(`(function(module){\n${runtimeCode}\n})(module)`, vm)
    runInContext(pageCode, vm)
    expect(pageOpts).toBeDefined()

    const rawData = typeof pageOpts!.data === 'function'
      ? (pageOpts!.data as () => Record<string, unknown>)()
      : ((pageOpts!.data as Record<string, unknown>) ?? {})
    const instance: Record<string, unknown> = {
      ...pageOpts,
      data: structuredClone(rawData),
      setData: vi.fn((patch: Record<string, unknown>) => {
        Object.assign(instance.data as Record<string, unknown>, structuredClone(patch))
      })
    }
    ;(pageOpts!.onLoad as () => void).call(instance)
    ;(instance.success as (text: string) => void).call(instance, '保存成功')
    await new Promise<void>(r => setImmediate(r))

    expect((instance.data as Record<string, unknown>).messageShow).toBe(true)
    expect((instance.data as Record<string, unknown>).messageType).toBe('success')
    expect((instance.data as Record<string, unknown>).messageContent).toBe('[提示] 保存成功')
    expect((instance.data as Record<string, unknown>).globalTriggered).toBe(1)
    expect(timers).toHaveLength(1)
    expect(timers[0]!.ms).toBe(60)

    timers[0]!.fn()
    await new Promise<void>(r => setImmediate(r))
    expect((instance.data as Record<string, unknown>).messageShow).toBe(false)

    ;(instance.success as (text: string) => void).call(instance, '卸载前提示')
    await new Promise<void>(r => setImmediate(r))
    expect((instance.data as Record<string, unknown>).messageShow).toBe(true)
    ;(pageOpts!.onUnload as () => void).call(instance)
    await new Promise<void>(r => setImmediate(r))
    expect((instance.data as Record<string, unknown>).messageShow).toBe(false)

    // 未声明 fuckmp 兼容的已安装第三方包仍必须在调用行拒绝
    const nonFmpRoot = await writeProject({
      'node_modules/random-web-pkg/package.json': JSON.stringify({
        name: 'random-web-pkg',
        version: '1.0.0',
        exports: { '.': './index.js' }
      }),
      'node_modules/random-web-pkg/index.js': 'export function useWebOnly() { return { x: 1 } }',
      'src/pages/index.vue': `
        <template><view>{{ x }}</view></template>
        <script setup lang="ts">
        import { useWebOnly } from 'random-web-pkg'
        const { x } = useWebOnly()
        </script>
      `
    })
    const badRes = await new Vue3MiniprogramCompiler({
      input: join(nonFmpRoot, 'src'),
      output: join(nonFmpRoot, 'dist'),
      appId: 'touristappid'
    }).compile()
    expect(badRes.errors.some(err => err.message.includes('无法静态编译 composable'))).toBe(true)
  })

  it('支持模板 .slice / .join / .trim 自底向上链式 WXS 降级与原生 <picker-view v-model> 双绑写回', async () => {
    const root = await writeProject({
      'src/pages/picker.vue': `
        <template>
          <view>
            <text class="summary">{{ crumbs.slice(0, 2).join(' / ') }}</text>
            <text class="trimmed">{{ rawNote.trim() }}</text>
            <picker-view v-model="indices">
              <picker-view-column>
                <view v-for="y in years" :key="y">{{ y }}</view>
              </picker-view-column>
              <picker-view-column>
                <view v-for="m in months" :key="m">{{ m }}</view>
              </picker-view-column>
            </picker-view>
          </view>
        </template>
        <script setup lang="ts">
        import { ref } from 'vue'
        const crumbs = ref(['华东区', '上海市', '浦东新区'])
        const rawNote = ref('  2026-12-29  ')
        const years = ref(['2025', '2026', '2027'])
        const months = ref(['01', '06', '12'])
        const indices = ref([1, 2])
        </script>
      `
    })

    const compiler = new Vue3MiniprogramCompiler({
      input: join(root, 'src'),
      output: join(root, 'dist'),
      appId: 'touristappid'
    })
    const result = await compiler.compile()
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const wxml = await readFile(join(root, 'dist/pages/picker.wxml'), 'utf8')
    expect(wxml).toContain("wxsH.join(wxsH.slice(crumbs, 0, 2), ' / ')")
    expect(wxml).toContain('wxsH.trim(rawNote)')
    expect(wxml).toContain('<picker-view value="{{indices}}" bindchange="_handlePicker_indices">')
    expect(wxml).not.toContain('bind:update:modelValue')

    const pageJson = JSON.parse(await readFile(join(root, 'dist/pages/picker.json'), 'utf8')) as {
      usingComponents?: Record<string, string>
    }
    expect(pageJson.usingComponents?.['picker-view']).toBeUndefined()

    // 校验 helpers.wxs 纯 ES5 执行语义且不含任何正则字面量（保证微信 wcc 100% 兼容）
    const wxsCode = await readFile(join(root, 'dist/helpers.wxs'), 'utf8')
    const codeWithoutComments = wxsCode.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '')
    expect(codeWithoutComments).not.toMatch(/\/[^/\n]+\/[gimsuy]*/)

    const wxsMod: { exports: Record<string, (...args: unknown[]) => unknown> } = { exports: {} }
    runInContext(wxsCode, createContext({ module: wxsMod, Math, parseInt }))
    expect(wxsMod.exports.join!(wxsMod.exports.slice!(['华东区', '上海市', '浦东新区'], 0, 2), ' / ')).toBe('华东区 / 上海市')
    expect(wxsMod.exports.slice!('2026-12-29', -5)).toBe('12-29')
    expect(wxsMod.exports.trim!('  \t\n2026-12-29 \u00A0 ')).toBe('2026-12-29')
    expect(wxsMod.exports.join!([], ' / ')).toBe('')

    // 校验生成的 _handlePicker_indices 在原生 bindchange 事件下正确写回 indices
    const pagePath = join(root, 'dist/pages/picker.js')
    const pageCode = await readFile(pagePath, 'utf8')
    const runtimeRel = pageCode.match(/\(['"]([^'"]*runtime-injection\.js)['"]\)/)?.[1]
    expect(runtimeRel).toBeTruthy()
    const runtimeCode = await readFile(resolve(dirname(pagePath), runtimeRel!), 'utf8')
    let pageOpts: Record<string, unknown> | undefined
    const runtimeMod = { exports: {} }
    const vm = createContext({
      console,
      module: runtimeMod,
      Page: (opts: Record<string, unknown>) => {
        pageOpts = opts
      },
      wx: { nextTick: (cb: () => void) => queueMicrotask(cb) },
      require: (id: string) => {
        if (id.endsWith('runtime-injection.js')) return runtimeMod.exports
        throw new Error(`Unexpected require: ${id}`)
      }
    })
    runInContext(`(function(module){\n${runtimeCode}\n})(module)`, vm)
    runInContext(pageCode, vm)
    const rawData = typeof pageOpts!.data === 'function'
      ? (pageOpts!.data as () => Record<string, unknown>)()
      : ((pageOpts!.data as Record<string, unknown>) ?? {})
    const instance: Record<string, unknown> = {
      ...pageOpts,
      data: structuredClone(rawData),
      setData: vi.fn((patch: Record<string, unknown>) => {
        Object.assign(instance.data as Record<string, unknown>, structuredClone(patch))
      })
    }
    ;(pageOpts!.onLoad as () => void).call(instance)
    ;(instance._handlePicker_indices as (e: { detail: { value: number[] } }) => void).call(instance, {
      detail: { value: [2, 0] }
    })
    await new Promise<void>(r => setImmediate(r))
    expect((instance.data as Record<string, unknown>).indices).toEqual([2, 0])
  })
})
