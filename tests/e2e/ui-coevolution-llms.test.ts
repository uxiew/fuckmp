/**
 * Naive UI llms.txt 反向驱动编译器增强端到端测试：
 * 1. 组件级 const slots = useSlots() 静态插槽存在性读取（<script setup> computed + <template> 条件 + 动态父插槽 observer 联动）及非法调用诊断
 * 2. fmp-mode="inline" 零实例容器动态 :class 叠加合并、编译期 $slots.<name> 静态折叠与 h4-h6/ul/ol/li/hr/a 排版标签支持
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/index.js'
import { writeFile } from '@/utils/index.js'
import {
  createWeChatInstance,
  flushWeChatWatchers,
  loadWeChatRegistration,
  runWeChatLifecycle,
  setWeChatProperties
} from '../helpers/native-wechat.js'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function compileProject(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'fmp-llms-coevolution-'))
  tempDirs.push(root)
  const input = join(root, 'src')
  const output = join(root, 'dist')
  for (const [relativePath, content] of Object.entries(files)) {
    await writeFile(join(input, relativePath), content)
  }
  const compiler = new Vue3MiniprogramCompiler({
    input,
    output,
    appId: 'touristappid',
    minify: false,
    sourcemap: false
  })
  const result = await compiler.compile()
  return { root, input, output, result }
}

describe('Naive UI llms.txt 反向驱动编译器增强', () => {
  it('支持组件 const slots = useSlots() 静态插槽存在性判断并联动 computed 与模板条件（零告警）', async () => {
    const { output, result } = await compileProject({
      'app.json': JSON.stringify({ pages: ['pages/index/index'] }),
      'components/PanelCard.vue': `<template>
  <view class="panel">
    <view v-if="showHeader" class="panel__header">
      <text v-if="props.title">{{ props.title }}</text>
      <slot v-else name="header" />
      <view v-if="hasHeaderExtra" class="panel__extra">
        <slot name="header-extra" />
      </view>
    </view>
    <view class="panel__body"><slot /></view>
    <view v-if="slots.footer" class="panel__footer">
      <slot name="footer" />
    </view>
  </view>
</template>
<script setup lang="ts">
import { computed, useSlots } from 'vue'

const props = withDefaults(defineProps<{ title?: string }>(), {
  title: ''
})
const slots = useSlots()
const showHeader = computed(() => Boolean(props.title || slots.header || slots['header-extra']))
const hasHeaderExtra = computed(() => Boolean(slots['header-extra']))
</script>`,
      'pages/index/index.vue': `<template>
  <view>
    <PanelCard>
      <text>纯正文无头尾</text>
    </PanelCard>
    <PanelCard>
      <template #header v-if="dynamicHeader"><text>动态标题</text></template>
      <template #header-extra><text>右上操作</text></template>
      <text>带插槽正文</text>
      <template #footer><text>底部栏</text></template>
    </PanelCard>
  </view>
</template>
<script setup lang="ts">
import { ref } from 'vue'
import PanelCard from '../../components/PanelCard.vue'

const dynamicHeader = ref(true)
</script>`
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const pageWxml = await readFile(join(output, 'pages/index/index.wxml'), 'utf8')
    const cardWxml = await readFile(join(output, 'components/PanelCard.wxml'), 'utf8')

    // header -> 686561646572, header-extra -> 6865616465722d6578747261, footer -> 666f6f746572
    expect(cardWxml).toContain('fmpSlotPresence.s_666f6f746572')
    expect(pageWxml).toContain('s_686561646572: (dynamicHeader)')
    expect(pageWxml).toContain('s_6865616465722d6578747261: true')
    expect(pageWxml).toContain('s_666f6f746572: true')

    const { options } = await loadWeChatRegistration(output, 'components/PanelCard', 'Component')
    expect(options.properties).toHaveProperty('fmpSlotPresence')

    // 1. 未传 title 与任何头尾插槽时，showHeader / hasHeaderExtra 均为 false（彻底消除空包裹层）
    const bareInst = createWeChatInstance(options, { title: '', fmpSlotPresence: {} })
    runWeChatLifecycle(bareInst, 'attached')
    await flushWeChatWatchers()
    expect(bareInst.data.showHeader).toBe(false)
    expect(bareInst.data.hasHeaderExtra).toBe(false)

    // 2. 父组件动态传入 fmpSlotPresence 更新时，observer 自动重算 computed
    setWeChatProperties(bareInst, { fmpSlotPresence: { s_686561646572: true } })
    await flushWeChatWatchers()
    expect(bareInst.data.showHeader).toBe(true)
    expect(bareInst.data.hasHeaderExtra).toBe(false)

    setWeChatProperties(bareInst, { fmpSlotPresence: { s_686561646572: false, s_6865616465722d6578747261: true } })
    await flushWeChatWatchers()
    expect(bareInst.data.showHeader).toBe(true)
    expect(bareInst.data.hasHeaderExtra).toBe(true)
  })

  it('对 useSlots() 的 VNode 调用、动态键与整对象读取输出明确诊断且不崩溃', async () => {
    const { output, result } = await compileProject({
      'app.json': JSON.stringify({ pages: ['pages/index/index'] }),
      'components/BadUseSlots.vue': `<template>
  <view>{{ ok }} {{ slots.default() }}</view>
</template>
<script setup lang="ts">
import { computed, ref, useSlots } from 'vue'

const key = ref('header')
const slots = useSlots()
const badCall = computed(() => Boolean(slots.header && slots.header()))
const badDyn = computed(() => Boolean(slots[key.value]))
const badWhole = computed(() => Object.keys(slots).length)
const ok = computed(() => String(Boolean(badCall.value)) + '-' + String(Boolean(badDyn.value)) + '-' + String(badWhole.value))
</script>`,
      'pages/index/index.vue': `<template>
  <BadUseSlots><text>child</text></BadUseSlots>
</template>
<script setup lang="ts">
import BadUseSlots from '../../components/BadUseSlots.vue'
</script>`
    })

    expect(result.errors).toEqual([])
    const slotWarnings = result.warnings.filter(w => w.message.includes('useSlots'))
    expect(slotWarnings.length).toBeGreaterThanOrEqual(3)

    const { options } = await loadWeChatRegistration(output, 'components/BadUseSlots', 'Component')
    const inst = createWeChatInstance(options, {})
    runWeChatLifecycle(inst, 'attached')
    await flushWeChatWatchers()
    expect(inst.data.ok).toBe('false-false-0')
  })

  it('支持 fmp-mode="inline" 动态 :class 叠加合并、编译期 $slots 折叠与 h4-h6/ul/ol/li/hr/a 排版标签', async () => {
    const { output, result } = await compileProject({
      'app.json': JSON.stringify({ pages: ['pages/index/index'] }),
      'components/InlineHeading.vue': `<template fmp-mode="inline">
  <h4 class="fmp-h4" :class="props.prefixBar ? 'fmp-h4--bar' : ''">
    <text v-if="$slots.prefix" class="fmp-h4__prefix">[<slot name="prefix" />]</text>
    <slot />
  </h4>
</template>
<script setup lang="ts">
const props = withDefaults(defineProps<{ prefixBar?: boolean }>(), {
  prefixBar: false
})
</script>
<style scoped>
.fmp-h4 { font-weight: 600; }
</style>`,
      'components/InlineList.vue': `<template fmp-mode="inline">
  <ul class="fmp-ul">
    <li><slot /></li>
    <hr />
  </ul>
</template>
<script setup lang="ts">
defineOptions({ name: 'NInlineList' })
</script>`,
      'pages/index/index.vue': `<template>
  <view>
    <InlineHeading prefix-bar class="caller-static" :class="isHighlighted ? 'caller-hl' : ''">
      无前缀标题
    </InlineHeading>
    <InlineHeading :class="{ 'caller-obj': isHighlighted }">
      <template #prefix v-if="showPrefix">TAG</template>
      条件前缀标题
    </InlineHeading>
    <InlineList>列表项</InlineList>
  </view>
</template>
<script setup lang="ts">
import { ref } from 'vue'
import InlineHeading from '../../components/InlineHeading.vue'
import InlineList from '../../components/InlineList.vue'

const isHighlighted = ref(true)
const showPrefix = ref(false)
</script>`
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const pageJson = JSON.parse(await readFile(join(output, 'pages/index/index.json'), 'utf8'))
    expect(pageJson.usingComponents ?? {}).toEqual({})

    const pageWxml = await readFile(join(output, 'pages/index/index.wxml'), 'utf8')
    // 1. 静态 class 与内外两层动态 :class 完整保留，互不覆盖
    expect(pageWxml).toContain('fmp-h4')
    expect(pageWxml).toContain('caller-static')
    expect(pageWxml).toContain('fmp-h4--bar')
    expect(pageWxml).toContain('caller-hl')
    expect(pageWxml).toContain('caller-obj')
    // 2. 第一个调用未提供 #prefix，$slots.prefix 编译期折叠为 false；第二个调用折叠为 (showPrefix)
    expect(pageWxml).toContain('showPrefix')
    expect(pageWxml).not.toContain('$slots')
    expect(pageWxml).toContain('列表项')
  })

  it('保证 useId() 在不同临时根目录编译时生成完全一致的可复现哈希前缀（不耦合宿主机绝对路径）', async () => {
    const sfcFiles = {
      'app.json': JSON.stringify({ pages: ['pages/index/index'] }),
      'components/IdBox.vue': `<template><view :id="boxId"><slot /></view></template>
<script setup lang="ts">
import { useId } from 'vue'
const boxId = useId()
</script>`,
      'pages/index/index.vue': `<template><IdBox>ok</IdBox></template>
<script setup lang="ts">
import IdBox from '../../components/IdBox.vue'
</script>`
    }
    const buildA = await compileProject(sfcFiles)
    const buildB = await compileProject(sfcFiles)
    const jsA = await readFile(join(buildA.output, 'components/IdBox.js'), 'utf8')
    const jsB = await readFile(join(buildB.output, 'components/IdBox.js'), 'utf8')
    expect(jsA.replace(/^\/\/ 编译时间: .*\n/m, '')).toBe(jsB.replace(/^\/\/ 编译时间: .*\n/m, ''))
  })
})
