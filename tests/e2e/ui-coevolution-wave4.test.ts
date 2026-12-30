/**
 * Wave 4 编译器反向增强回归测试：
 * 1. `<template :fmp-host-style="...">` 一元正负号、减法/除法/取模、大小比较与模板字面量静态折叠及动态 ES5 降级（零反引号泄漏）
 * 2. `<template fmp-mode="inline">`（如 `<NGi :span="12" :cols="24">`）模板字面量展开与编译期静态算术折叠（零 WXS 绑定开销）
 * 3. `fuckmp create` 脚手架生成无隐私路径泄漏的 `AGENTS.md`
 */

import { describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { extractTemplateHostStyleSpec, resolveCallSiteHostStyle } from '@/compiler/compiler-host-style.js'
import { createInitialTransformContext } from '@/compiler/transform-context.js'
import { createBasicTemplateFiles } from '@/cli/commands/create-basic-template-files.js'

describe('Wave 4 编译器与组件库协同增强', () => {
  it('支持 :fmp-host-style 的算术、比较、一元与模板字面量静态折叠及动态 ES5 拼接降级', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'fuckmp-wave4-host-style-'))
    try {
      const files: Record<string, string> = {
        'src/app.vue': `<template><view /></template>\n<script setup lang="ts"></script>\n`,
        'src/components/DescCell.vue': `<template fmp-mode="native" :fmp-host-style="\`width: \${(props.span / props.cols) * 100}%;\${props.offset > 0 ? \` margin-left: \${(props.offset / props.cols) * 100}%;\` : ''}\`">
  <view class="cell"><slot /></view>
</template>
<script setup lang="ts">
interface Props {
  span?: number
  cols?: number
  offset?: number
}
const props = withDefaults(defineProps<Props>(), {
  span: 1,
  cols: 4,
  offset: 0
})
</script>
`,
        'src/components/LeadingExprHost.vue': `<template fmp-mode="native" :fmp-host-style="\`\${props.prefix}width: \${+props.cols - 1}px; z-index: \${props.cols % 3};\`">
  <view />
</template>
<script setup lang="ts">
withDefaults(defineProps<{ prefix?: string; cols?: number }>(), {
  prefix: 'display: block; ',
  cols: 7
})
</script>
`,
        'src/pages/index/index.vue': `<template>
  <view class="row">
    <DescCell :span="2" :cols="4" :offset="1">静态折叠</DescCell>
    <DescCell :span="dynamicSpan" :cols="4">动态降级</DescCell>
    <DescCell :span="1" :cols="0">除零保护</DescCell>
    <LeadingExprHost :prefix="dynPrefix" :cols="dynCols" />
    <LeadingExprHost />
  </view>
</template>
<script setup lang="ts">
import { ref } from 'vue'
import DescCell from '../../components/DescCell.vue'
import LeadingExprHost from '../../components/LeadingExprHost.vue'

const dynamicSpan = ref(3)
const dynPrefix = ref('flex: 1; ')
const dynCols = ref(5)
</script>
`
      }

      for (const [rel, content] of Object.entries(files)) {
        const full = join(projectRoot, rel)
        await mkdir(dirname(full), { recursive: true })
        await writeFile(full, content, 'utf8')
      }

      const outDir = join(projectRoot, 'dist')
      const compiler = new Vue3MiniprogramCompiler({
        input: join(projectRoot, 'src'),
        output: outDir,
        appId: 'test-wave4-appid'
      })
      const res = await compiler.compile()
      expect(res.errors).toEqual([])

      const pageWxml = await readFile(join(outDir, 'pages/index/index.wxml'), 'utf8')
      expect(pageWxml).not.toContain('`')
      expect(pageWxml).toContain('style="width: 50%; margin-left: 25%;"')
      expect(pageWxml).toContain('style="display: block; width: 6px; z-index: 1;"')
      expect(pageWxml).toContain("'' + ((dynPrefix))")
      expect(pageWxml).toContain('dynamicSpan')
      expect(pageWxml).not.toContain('Infinity')
      expect(pageWxml).not.toContain('NaN')
    } finally {
      await rm(projectRoot, { recursive: true, force: true })
    }
  })

  it('完整覆盖 compiler-host-style 新增比较运算符、取模除零、空模板字面量与单引号 <template> 提取分支', () => {
    const spec = extractTemplateHostStyleSpec(
      {},
      `<template :fmp-host-style='props.span <= 0 ? "display: none;" : ""'><view /></template>`
    )
    expect(spec).toEqual({ kind: 'expr', source: 'props.span <= 0 ? "display: none;" : ""' })

    const ctx = createInitialTransformContext('Gi.vue', false)
    ctx.props = {
      span: { type: Number, default: 2 },
      cols: { type: Number, default: 4 },
      zero: { type: Number, default: 0 },
      tag: { type: String, default: 'a\nb' }
    }
    ctx.propNamespaces = new Set(['props'])

    const evalExpr = (source: string, attrs = new Map<string, string | null>()) => {
      ctx.nativeHostStyle = { kind: 'expr', source }
      return resolveCallSiteHostStyle(ctx, attrs, v => v)
    }

    expect(evalExpr('``')).toBeUndefined()
    expect(evalExpr('props.span < props.cols ? `order: ${props.cols - props.span};` : ""')).toBe('order: 2;')
    expect(evalExpr('props.span <= 2 && props.cols >= 4 && props.cols > 1 ? `order: ${props.cols % 3};` : ""')).toBe('order: 1;')
    expect(evalExpr('`order: ${props.span % props.zero};`')).toBeUndefined()
    expect(evalExpr('`order: ${+props.span};`', new Map([['span', '{{dyn}}']]))).toContain('+((dyn))')
    expect(evalExpr('`content: "${props.tag}";`', new Map([['tag', 'a\nb'], ['span', '{{dyn}}']]))).toBe('content: "a\nb";')
    expect(evalExpr('`${props.tag}${props.span}`', new Map([['span', '{{dyn}}']]))).toContain('\\n')
    expect(evalExpr('props.span << 1')).toBeUndefined()
    expect(evalExpr('~props.span')).toBeUndefined()
  })

  it('支持 fmp-mode="inline" 内联栅格组件的全部算术比较、逻辑合并与模板字面量边界折叠', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'fuckmp-wave4-inline-grid-'))
    try {
      const files: Record<string, string> = {
        'src/app.vue': `<template><view /></template>\n<script setup lang="ts"></script>\n`,
        'src/components/InlineGi.vue': `<template fmp-mode="inline">
  <view
    class="fmp-ui-gi"
    :style="{
      display: props.span <= 0 || !props.visible ? 'none' : (props.span >= props.cols && props.cols > 0 ? 'flex' : 'block'),
      width: \`\${(props.span / props.cols) * 100}%\`,
      marginLeft: props.offset > 0 && props.offset < props.cols ? \`\${(props.offset / props.cols) * 100}%\` : \`\`,
      order: +props.priority - (props.cols % 5),
      zIndex: (props.fallbackOrder ?? 1)
    }"
  >
    <text>{{ \`\${props.prefix}\${props.span}\` }}</text>
    <slot />
  </view>
</template>
<script setup lang="ts">
interface Props {
  span?: number
  cols?: number
  offset?: number
  priority?: number
  visible?: boolean
  fallbackOrder?: number
  prefix?: string
}
const props = withDefaults(defineProps<Props>(), {
  span: 6,
  cols: 24,
  offset: 0,
  priority: 5,
  visible: true,
  fallbackOrder: 2,
  prefix: ''
})
</script>
`,
        'src/pages/index/index.vue': `<template>
  <view class="grid">
    <InlineGi :span="12" :cols="24" :offset="6" :priority="5">半宽偏移列</InlineGi>
    <InlineGi :span="24" :cols="24" :priority="4">满宽列</InlineGi>
    <InlineGi :span="liveSpan" :cols="24" :prefix="livePrefix">响应式列</InlineGi>
  </view>
</template>
<script setup lang="ts">
import { ref } from 'vue'
import InlineGi from '../../components/InlineGi.vue'

const liveSpan = ref(8)
const livePrefix = ref('#')
</script>
`
      }

      for (const [rel, content] of Object.entries(files)) {
        const full = join(projectRoot, rel)
        await mkdir(dirname(full), { recursive: true })
        await writeFile(full, content, 'utf8')
      }

      const outDir = join(projectRoot, 'dist')
      const compiler = new Vue3MiniprogramCompiler({
        input: join(projectRoot, 'src'),
        output: outDir,
        appId: 'test-wave4-inline-appid'
      })
      const res = await compiler.compile()
      expect(res.errors).toEqual([])

      const pageWxml = await readFile(join(outDir, 'pages/index/index.wxml'), 'utf8')
      expect(pageWxml).not.toContain('`')
      expect(pageWxml).not.toContain('<inline-gi')
      expect(pageWxml).toContain('display: block; width: 50%; margin-left: 25%; order: 1; z-index: 2;')
      expect(pageWxml).toContain('display: flex; width: 100%; margin-left: ; order: 0; z-index: 2;')
      expect(pageWxml).toContain("'' + ((livePrefix)) + ((liveSpan))")
    } finally {
      await rm(projectRoot, { recursive: true, force: true })
    }
  })

  it('createBasicTemplateFiles 包含无本地路径泄漏的 AGENTS.md', () => {
    const tsFiles = createBasicTemplateFiles({ typescript: true, scss: true })
    const jsFiles = createBasicTemplateFiles({ typescript: false, scss: false })

    expect(tsFiles['AGENTS.md']).toContain('<script setup lang="ts">')
    expect(tsFiles['AGENTS.md']).toContain('fuckmp-ui/button')
    expect(tsFiles['AGENTS.md']).toContain('npx skills add uxiew/fuckmp')
    expect(tsFiles['AGENTS.md']).not.toMatch(/\/Users\//)

    expect(jsFiles['AGENTS.md']).toContain('<script setup>')
    expect(jsFiles['AGENTS.md']).not.toContain('lang="ts"')
  })
})
