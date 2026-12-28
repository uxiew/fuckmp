/**
 * 架构边界与编译管线不变量守卫测试。
 *
 * 使用 esbuild metafile 追踪完整传递依赖图，确保 CLI 与主编译器不直接或间接耦合任何遗留模块。
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'
import { addScopeAttributes, generateScopeId } from '@/generator/shared-generator-utils.js'
import { addScopedStyles, generateStyleScopeId, transformStyleUnits } from '@/transformer/style-transformer-utils.js'

const LEGACY_MODULE_PATH_PATTERNS = [
  /(?:^|\/)src\/plugins\//,
  /(?:^|\/)src\/runtime\//,
  /(?:^|\/)src\/compiler\/runtime-integration(?:-utils)?\.ts$/,
  /(?:^|\/)src\/transformer\/enhanced-script-transformer\.ts$/
]

describe('编译主链路架构边界门禁', () => {
  it('CLI 与主编译器的完整传递依赖图严禁包含 plugins / runtime / runtime-integration / enhanced-script-transformer 遗留模块', async () => {
    const result = await build({
      entryPoints: [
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
})
