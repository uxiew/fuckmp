import { mkdtemp, readFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { runInNewContext } from 'node:vm'
import { parse } from 'node-html-parser'
import { afterEach, describe, expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/index.js'
import { writeFile } from '@/utils/index.js'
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

async function compileProject(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'fmp-dx-fixes-'))
  tempDirs.push(root)
  const input = join(root, 'src')
  const output = join(root, 'dist')
  for (const [relativePath, content] of Object.entries(files)) {
    await writeFile(join(input, relativePath), content)
  }
  const compiler = new Vue3MiniprogramCompiler({
    input,
    output,
    appId: 'wx1234567890abcdef',
    minify: false,
    sourcemap: false
  })
  const result = await compiler.compile()
  return { root, input, output, result }
}

describe('DX 扫描修复回归测试', () => {
  it('执行生成的组件代码，模板能读取并计算父组件传入的任意静态非 prop 属性', async () => {
    const { output, result } = await compileProject({
      'app.json': JSON.stringify({ pages: ['pages/index/index'] }),
      'components/AttrProbe.vue': `<template>
  <text>{{ $attrs.n + 1 }}|{{ $attrs['custom-value'].count }}|{{ $attrs.label === undefined }}|{{ $attrs.missing === undefined }}|{{ $attrs.explicit === null }}|{{ $attrs.bare === '' }}</text>
  <view />
</template>
<script setup>
defineOptions({ inheritAttrs: false })
defineProps({ label: String })
</script>`,
      'components/AttrWrapper.vue': `<template><AttrProbe :explicit="0" /></template>
<script setup>import AttrProbe from './AttrProbe.vue'</script>`,
      'pages/index/index.vue': `<template>
  <AttrWrapper :n="n" :custom-value="payload" label="declared" :explicit="null" bare />
</template>
<script setup>
import AttrWrapper from '../../components/AttrWrapper.vue'
const n = 41
const payload = { count: 7 }
</script>`
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const page = await loadWeChatRegistration(output, 'pages/index/index', 'Page')
    const wrapper = await loadWeChatRegistration(output, 'components/AttrWrapper', 'Component')
    const child = await loadWeChatRegistration(output, 'components/AttrProbe', 'Component')
    const parent = createWeChatInstance(page.options)
    runWeChatLifecycle(parent, 'onLoad')
    await flushWeChatWatchers()

    function bindings(wxml: string, tag: string, data: Record<string, unknown>) {
      const scope = { ...data }
      for (const [, name, body] of wxml.matchAll(/<wxs module="([^"]+)">([\s\S]*?)<\/wxs>/g)) {
        scope[name!] = runInNewContext(`(function(module) { ${body}; return module.exports })({})`)
      }
      return Object.fromEntries(Object.entries(parse(wxml).querySelector(tag)!.attributes)
        .map(([name, value]) => {
          const expression = /^\{\{([\s\S]*)\}\}$/.exec(value)
          return [name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()),
            expression ? runInNewContext(expression[1]!, scope) : value]
        }))
    }
    const middle = createWeChatInstance(wrapper.options, bindings(page.wxml, 'attr-wrapper', parent.viewData))
    runWeChatLifecycle(middle, 'attached')
    await flushWeChatWatchers()
    const incoming = bindings(wrapper.wxml, 'attr-probe', middle.viewData)
    expect(incoming.label).toBe('declared')
    for (const name of Object.keys(incoming)) expect(child.options.properties).toHaveProperty(name)
    const instance = createWeChatInstance(child.options, incoming)
    runWeChatLifecycle(instance, 'attached')
    await flushWeChatWatchers()
    const text = parse(child.wxml).querySelector('text')!.text
    expect(text.replace(/\{\{([^{}]*)\}\}/g, (_, expression: string) => String(runInNewContext(expression, instance.viewData))))
      .toBe('42|7|true|true|true|true')
  })

  it('支持组件模板直接读取 $attrs 与 $slots 并在运行时拿到父组件透传值', async () => {
    const { output, result } = await compileProject({
      'app.json': JSON.stringify({ pages: ['pages/index/index'] }),
      'components/SlotAttrs.vue': `<template>
  <view>
    <text>attrs={{ $attrs.title }}|aria={{ $attrs['aria-label'] }}|default={{ !!$slots.default }}|footer={{ !!$slots.footer }}</text>
    <slot />
    <view wx:if="false" />
    <view v-if="$slots.footer"><slot name="footer" /></view>
  </view>
</template>
<script setup>
</script>`,
      'pages/index/index.vue': `<template>
  <view>
    <SlotAttrs title="Hi" aria-label="Card">
      <text>body</text>
    </SlotAttrs>
    <SlotAttrs title="Full" aria-label="FullCard">
      <text>body2</text>
      <template #footer><text>foot</text></template>
    </SlotAttrs>
  </view>
</template>
<script setup>
import SlotAttrs from '../../components/SlotAttrs.vue'
</script>`
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const childWxml = await readFile(join(output, 'components/SlotAttrs.wxml'), 'utf8')
    const pageWxml = await readFile(join(output, 'pages/index/index.wxml'), 'utf8')

    expect(childWxml).toContain('fmpAttrX7469746c65')
    expect(childWxml).toContain('fmpAttrX617269612d6c6162656c')
    expect(childWxml).toContain('fmpSlotPresence.s_64656661756c74')
    expect(childWxml).toContain('fmpSlotPresence.s_666f6f746572')
    expect(childWxml).not.toContain('$attrs')
    expect(childWxml).not.toContain('$slots')

    expect(pageWxml).toContain('fmp-attr-x7469746c65="Hi"')
    expect(pageWxml).toContain('fmp-attr-x617269612d6c6162656c="Card"')
    expect(pageWxml).toContain('s_64656661756c74: true')
    expect(pageWxml).toContain('s_666f6f746572: true')

    const { options } = await loadWeChatRegistration(output, 'components/SlotAttrs', 'Component')
    expect(options.properties).toMatchObject({
      fmpAttrX7469746c65: expect.any(Object),
      fmpAttrX617269612d6c6162656c: expect.any(Object),
      fmpSlotPresence: expect.any(Object)
    })

    const instance = createWeChatInstance(options, {
      fmpAttrX7469746c65: 'Hi',
      fmpAttrX617269612d6c6162656c: 'Card',
      fmpSlotPresence: { s_64656661756c74: true }
    })
    runWeChatLifecycle(instance, 'attached')
    await flushWeChatWatchers()
    expect(instance.data.fmpAttrX7469746c65).toBe('Hi')
    expect(instance.data.fmpAttrX617269612d6c6162656c).toBe('Card')
    expect(Boolean((instance.data.fmpSlotPresence as Record<string, boolean>).s_64656661756c74)).toBe(true)
    expect(Boolean((instance.data.fmpSlotPresence as Record<string, boolean>).s_666f6f746572)).toBe(false)
  })

  it('无法原生等价的 $attrs / $slots 模板写法给出带文件与行号的编译期诊断', async () => {
    const { input, output, result } = await compileProject({
      'app.json': JSON.stringify({ pages: ['pages/index/index'] }),
      'components/BadSlotAttrs.vue': `<template>
  <view>
    <text>{{ $attrs }}</text>
    <text>{{ $attrs[dynKey] }}</text>
    <text>{{ $slots.default() }}</text>
    <text>{{ $slots[dynSlot] }}</text>
  </view>
  <view v-bind="$attrs" />
  <text>{{ $attrs[dynKey] + 1 }}</text>
  <text>{{ $attrs.n ?? 1 }}</text>
</template>
<script setup>
const dynKey = 'title'
const dynSlot = 'footer'
</script>`,
      'pages/index/index.vue': `<template>
  <view>
    <text>{{ $attrs.title }}</text>
    <text v-if="$slots.footer">foot</text>
    <BadSlotAttrs />
  </view>
</template>
<script setup>
import BadSlotAttrs from '../../components/BadSlotAttrs.vue'
</script>`
    })

    expect(result.errors).toEqual([])
    const childFile = join(input, 'components/BadSlotAttrs.vue')
    const pageFile = join(input, 'pages/index/index.vue')

    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: childFile, line: 3, message: expect.stringContaining('$attrs')
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: childFile, line: 4, message: expect.stringContaining('$attrs')
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: childFile, line: 5, message: expect.stringContaining('$slots')
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: childFile, line: 6, message: expect.stringContaining('$slots')
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: childFile, line: 8, message: expect.stringContaining('v-bind object spread')
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: childFile, line: 9, message: expect.stringContaining('$attrs')
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: childFile, line: 10, message: expect.stringContaining('non-native WXML expression')
    }))
    expect(await readFile(join(output, 'components/BadSlotAttrs.wxml'), 'utf8')).not.toContain('null + 1')
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: pageFile, line: 3, message: expect.stringContaining('$attrs')
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: pageFile, line: 4, message: expect.stringContaining('$slots')
    }))
  })

  it.each(['Page', 'Component'] as const)('%s 中 v-model.trim 输入中保留空格，blur 后整理输入框显示', async register => {
    const base = register === 'Page' ? 'pages/index/index' : 'components/TrimBox'
    const files: Record<string, string> = {
      'app.json': JSON.stringify({ pages: ['pages/index/index'] }),
      ...(register === 'Component' ? {
        'pages/index/index.vue': `<template><TrimBox /></template><script setup>import TrimBox from '../../components/TrimBox.vue'</script>`
      } : {}),
      [`${base}.vue`]: `<template>
  <view>
    <input id="name" v-model.trim="name" />
    <textarea id="bio" v-model.trim="bio" />
    <button id="reset" @tap="resetName">reset</button>
  </view>
</template>
<script setup>
import { ref } from 'vue'
const name = ref('')
const bio = ref('')
function resetName() { name.value = 'Reset' }
</script>`
    }

    const { output, result } = await compileProject(files)
    expect(result.errors).toEqual([])

    const { options, wxml } = await loadWeChatRegistration(output, base, register)
    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, register === 'Page' ? 'onLoad' : 'attached')
    await flushWeChatWatchers()

    const evalDisplayValue = (trimKey: string, modelKey: string) => {
      const state = instance.data[trimKey] as { raw: string; trimmed: string } | null | undefined
      const model = instance.data[modelKey]
      return state && state.trimmed === model ? state.raw : model
    }

    // 输入带前后空格的值：模型为 trim 后值，输入框显示值仍保留前后空格
    dispatchWeChatEvent(instance, wxml, '#name', 'input', { value: '  Ada  ' })
    await flushWeChatWatchers()
    expect(instance.data.name).toBe('Ada')
    expect(evalDisplayValue('_fmpTrim_1', 'name')).toBe('  Ada  ')

    // blur 后清理原始展示态，输入框显示整理为 trim 后值
    dispatchWeChatEvent(instance, wxml, '#name', 'blur', { value: '  Ada  ' })
    await flushWeChatWatchers()
    expect(instance.data.name).toBe('Ada')
    expect(instance.data._fmpTrim_1).toBeNull()
    expect(evalDisplayValue('_fmpTrim_1', 'name')).toBe('Ada')

    // textarea 同样对齐：输入中保留原样空格，blur 后整理
    dispatchWeChatEvent(instance, wxml, '#bio', 'input', { value: '  line 1  ' })
    await flushWeChatWatchers()
    expect(instance.data.bio).toBe('line 1')
    expect(evalDisplayValue('_fmpTrim_2', 'bio')).toBe('  line 1  ')
    dispatchWeChatEvent(instance, wxml, '#bio', 'blur', { value: '  line 1  ' })
    await flushWeChatWatchers()
    expect(evalDisplayValue('_fmpTrim_2', 'bio')).toBe('line 1')

    // 编辑中若脚本主动改写模型值，输入框立即展示新模型值
    dispatchWeChatEvent(instance, wxml, '#name', 'input', { value: '  Bob  ' })
    await flushWeChatWatchers()
    expect(evalDisplayValue('_fmpTrim_1', 'name')).toBe('  Bob  ')
    dispatchWeChatEvent(instance, wxml, '#reset', 'tap')
    await flushWeChatWatchers()
    expect(instance.data.name).toBe('Reset')
    expect(evalDisplayValue('_fmpTrim_1', 'name')).toBe('Reset')
  })

  it('第 3 类编译期诊断均携带准确的源码文件路径与行号', async () => {
    const { input, result } = await compileProject({
      'app.json': JSON.stringify({ pages: ['pages/index/index'] }),
      'components/CustomModel.vue': `<template>
  <view>{{ title }}</view>
</template>
<script setup>
const title = defineModel('title', {
  set(v) { return String(v).toUpperCase() }
})
const [label, mods] = defineModel('label')
</script>`,
      'components/NamedOptions.vue': `<template>
  <view>named</view>
</template>
<script setup>
defineOptions({ name: 'ProbeNamedMacro', customOptions: true })
</script>`,
      'pages/index/index.vue': `<template>
  <view>
    <CustomModel v-model:title.capitalize="title" />
    <view v-for="(value, key, index) in rows" :key="key">{{ value }}</view>
    <button @[eventName]="hit">hit</button>
    <view v-bind="attrs">spread</view>
    <text v-once>{{ count }}</text>
    <text v-memo="[count]">{{ count }}</text>
    <Teleport to="body"><view>tp</view></Teleport>
    <KeepAlive><NamedOptions /></KeepAlive>
    <Suspense><view>susp</view></Suspense>
  </view>
</template>
<script setup>
import { ref } from 'vue'
import CustomModel from '../../components/CustomModel.vue'
import NamedOptions from '../../components/NamedOptions.vue'
const title = ref('seed')
const rows = ref({ a: 1 })
const eventName = ref('click')
const attrs = ref({ id: 'x' })
const count = ref(0)
function hit() {}
</script>`
    })

    expect(result.errors).toEqual([])
    const pageFile = join(input, 'pages/index/index.vue')
    const customModelFile = join(input, 'components/CustomModel.vue')
    const namedOptionsFile = join(input, 'components/NamedOptions.vue')

    expect(result.warnings).not.toContainEqual(expect.objectContaining({
      file: pageFile, line: 3, message: expect.stringContaining('v-model')
    }))
    expect(result.warnings).not.toContainEqual(expect.objectContaining({
      file: customModelFile, line: 5, message: expect.stringContaining('defineModel 降级')
    }))
    expect(result.warnings).not.toContainEqual(expect.objectContaining({
      file: customModelFile, line: 8, message: expect.stringContaining('defineModel 降级')
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: pageFile, line: 4, message: '模板降级: v-for object enumeration'
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: pageFile, line: 4, message: '模板降级: non-native v-for key'
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: pageFile, line: 5, message: '模板降级: dynamic v-on argument'
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: pageFile, line: 6, message: '模板降级: v-bind object spread'
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: pageFile, line: 7, message: '模板降级: v-once'
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: pageFile, line: 8, message: '模板降级: v-memo'
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: pageFile, line: 9, message: expect.stringContaining('Teleport')
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: pageFile, line: 10, message: expect.stringContaining('KeepAlive')
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: pageFile, line: 11, message: expect.stringContaining('Suspense')
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: namedOptionsFile, line: 5, message: expect.stringContaining('defineOptions 降级')
    }))
    // KeepAlive / Suspense 不再被误报为未找到组件
    expect(result.warnings.some(w => /KeepAlive|Suspense/.test(w.message) && w.message.includes('未找到'))).toBe(false)
  })
})
