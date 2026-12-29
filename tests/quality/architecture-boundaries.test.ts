/**
 * 架构边界与编译管线不变量守卫测试。
 *
 * 使用 esbuild metafile 追踪完整传递依赖图，确保 CLI 与主编译器不直接或间接耦合任何遗留模块。
 */

import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'
import fg from 'fast-glob'
import { resolveProjectConfig } from '@/config/project-config.js'
import { addScopeAttributes, generateScopeId } from '@/generator/shared-generator-utils.js'
import { addScopedStyles, generateStyleScopeId, transformStyleUnits } from '@/transformer/style-transformer-utils.js'
import { FROZEN_BUILTIN_UI_COMPONENT_NAMES } from '@/transformer/ui/registry.js'

const LEGACY_MODULE_PATH_PATTERNS = [
  /(?:^|\/)src\/plugins\//,
  /(?:^|\/)src\/runtime\//,
  /(?:^|\/)src\/optimization\//,
  /(?:^|\/)src\/compiler\/runtime-integration(?:-utils)?\.ts$/,
  /(?:^|\/)src\/transformer\/enhanced-script-transformer\.ts$/
]

const REMOVED_LEGACY_PATHS = [
  'src/plugins',
  'src/runtime',
  'src/optimization',
  'scripts/run-tests.ts',
  'src/compiler/runtime-integration.ts',
  'src/compiler/runtime-integration-utils.ts',
  'src/transformer/enhanced-script-transformer.ts'
]

const PURE_TYPE_DECLARATION_MODULES = new Set([
  'src/config/user-config-types.ts',
  'src/types/ast-base.ts',
  'src/types/ast-expressions.ts',
  'src/types/ast-statements.ts',
  'src/types/ast-vue.ts',
  'src/types/ast.ts'
])

describe('编译主链路架构边界门禁', () => {
  it('已物理移除的遗留目录与桥接文件不得重新出现，且根库入口与 CLI 完整传递依赖图零遗留耦合', async () => {
    for (const removedPath of REMOVED_LEGACY_PATHS) {
      expect(existsSync(join(process.cwd(), removedPath)), `${removedPath} 应已物理删除`).toBe(false)
    }

    const result = await build({
      entryPoints: [
        join(process.cwd(), 'src/index.ts'),
        join(process.cwd(), 'src/cli/index.ts'),
        join(process.cwd(), 'src/compiler/compiler.ts')
      ],
      bundle: true,
      write: false,
      outdir: join(process.cwd(), 'dist/.metafile-check'),
      platform: 'node',
      format: 'esm',
      packages: 'external',
      metafile: true
    })

    const inputs = Object.keys(result.metafile.inputs).map(input => input.replace(/\\/g, '/'))
    expect(inputs.length).toBeGreaterThan(50)

    const leakedLegacyModules = inputs.filter(input =>
      LEGACY_MODULE_PATH_PATTERNS.some(pattern => pattern.test(input))
    )

    expect(leakedLegacyModules).toEqual([])

    const reachedSet = new Set(inputs)
    const allSourceFiles = (await fg('src/**/*.ts', { cwd: process.cwd() }))
      .map(file => file.replace(/\\/g, '/'))
      .sort()
    const orphanedRuntimeModules = allSourceFiles.filter(
      file => !PURE_TYPE_DECLARATION_MODULES.has(file) && !reachedSet.has(file)
    )
    expect(orphanedRuntimeModules).toEqual([])
  })

  it('StyleParser 不重复挂载单位转换插件（单位转换统一由 StyleTransformer 在 v-bind 降级后单次执行）', () => {
    const styleParserSource = readFileSync(join(process.cwd(), 'src/parser/style-parser.ts'), 'utf8')
    expect(styleParserSource).not.toContain('createStyleUnitPlugin')
  })

  it('WXML 生成器后备 generateScopeId 与 WXSS generateStyleScopeId 保持完全一致的哈希长度与输出', () => {
    for (const sample of [
      'src/pages/index/index.vue',
      'src/components/HelloWorld.vue',
      'packages/ui/src/button/Comp.vue'
    ]) {
      expect(generateScopeId(sample)).toBe(generateStyleScopeId(sample))
    }
  })

  it('Scoped 样式统一输出 Skyline 兼容的 .fmp-scope-* 类选择器，且单位转换保留原生 vh/vw', () => {
    const scopedCss = addScopedStyles('.btn { min-height: 100vh; width: 50vw; }', 'abc123')
    expect(scopedCss).toContain('.btn.fmp-scope-abc123')
    expect(scopedCss).not.toContain('[data-v-')

    const scopedWxml = addScopeAttributes('<button class="{{cls}}">确定</button>', 'abc123')
    expect(scopedWxml).toBe('<button class="{{cls}} fmp-scope-abc123">确定</button>')
    expect(scopedWxml).not.toContain('data-v-')

    const unitsCss = transformStyleUnits('.box { width: 16px; min-height: 100vh; max-width: 80vw; }', true)
    expect(unitsCss).toContain('width: 32rpx')
    expect(unitsCss).toContain('min-height: 100vh')
    expect(unitsCss).toContain('max-width: 80vw')
  })

  it('resolveProjectConfig 返回深度冻结的单一配置快照，内置虚拟 fuckmp/ui 组件清单保持冻结不扩张', () => {
    const resolved = resolveProjectConfig(
      { input: 'src', output: 'dist', appId: 'touristappid' },
      { cwd: join(process.cwd(), 'dist/.non-existent-cfg-dir'), silent: true }
    )
    expect(Object.isFrozen(resolved)).toBe(true)
    expect(Object.isFrozen(resolved.compiler)).toBe(true)
    expect(Object.isFrozen(resolved.compiler.features)).toBe(true)
    expect(Object.isFrozen(resolved.css)).toBe(true)
    expect(Object.isFrozen(resolved.pageTitles)).toBe(true)

    expect(Object.isFrozen(FROZEN_BUILTIN_UI_COMPONENT_NAMES)).toBe(true)
    expect(FROZEN_BUILTIN_UI_COMPONENT_NAMES).toEqual([
      'Text', 'Divider', 'Tag', 'Card', 'Cell',
      'GridRow', 'GridCol', 'Icon', 'Space', 'Flex',
      'Layout', 'LayoutHeader', 'LayoutContent', 'LayoutFooter', 'LayoutSider',
      'Button', 'Input', 'Textarea', 'Switch', 'Checkbox',
      'CheckboxGroup', 'Radio', 'RadioGroup'
    ])
  })

  it('公开文档与脚本不包含开发机本地用户目录硬编码或文档时区后缀', async () => {
    const trackedDocsAndScripts = await fg(
      [
        'README.md',
        'AGENTS.md',
        'docs/**/*.md',
        'packages/ui/**/*.md',
        'examples/*/README.md',
        'scripts/**/*.ts'
      ],
      {
        cwd: process.cwd(),
        ignore: ['**/node_modules/**', '**/dist/**', 'docs/history-session/**']
      }
    )

    const violations: string[] = []
    for (const relativeFile of trackedDocsAndScripts.sort()) {
      const content = readFileSync(join(process.cwd(), relativeFile), 'utf8')
      if (/\/Users\/[A-Za-z0-9_-]+\//.test(content)) {
        violations.push(`${relativeFile}: 包含开发机本地用户目录路径 (/Users/...)`)
      }
      if (/(?:Asia\/Shanghai|Asia\/Tokyo|\b(?:CST|JST|UTC)\b)/.test(content)) {
        violations.push(`${relativeFile}: 包含时区后缀`)
      }
    }

    expect(violations).toEqual([])
  })
})
