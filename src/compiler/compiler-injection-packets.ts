import type { CompileResult } from '@/types/index.js'
import { getOutputPath, logger, writeFile } from '@/utils/index.js'
import { kebabCase } from '@/generator/shared-generator-utils.js'
import { NATIVE_INJECT_PROPERTY } from '@/parser/script-provide-inject-utils.js'
import { enableInjectionPacket, injectProvidedAttrsToWxml } from '@/transformer/script-provide-inject-transformer.js'
import type { CompiledRuntimeRecord } from './compiler-runtime-utils.js'

export async function refreshInjectionPackets(
  pages: ReadonlyMap<string, CompiledRuntimeRecord>,
  components: ReadonlyMap<string, CompiledRuntimeRecord>,
  input: string,
  output: string,
  warnings?: CompileResult['warnings'],
  singleFile?: string
): Promise<void> {
  const records = [...pages, ...components]
  const hasProviders = records.some(([, record]) => record.context.providedValues)
  await Promise.all(records.map(async ([file, record]) => {
    if (singleFile && singleFile !== file) return
    const { context, renderedWxml } = record
    if (!renderedWxml) return
    if (!context.isPage && !context.injectedValues) delete context.props[NATIVE_INJECT_PROPERTY]
    const rendered = hasProviders && context.components.size > 0
      ? injectProvidedAttrsToWxml(renderedWxml.content, context)
      : undefined
    if (!context.isPage && rendered && rendered.wxml !== renderedWxml.content) enableInjectionPacket(context)
    const authored = rendered?.skipped.size ? injectProvidedAttrsToWxml(renderedWxml.source, context).skipped : undefined
    for (const [tag] of rendered?.skipped ?? []) {
      const match = [...(authored ?? [])].find(([name]) => kebabCase(name) === kebabCase(tag))
      const line = renderedWxml.line + renderedWxml.source.slice(0, match?.[1] ?? 0).split('\n').length - 1
      const message = `provide/inject 降级: 无法安全透传到插槽或已声明 fmp-inject 的 <${tag}>`
      warnings?.push({ file, line, message })
      logger.warn(`${file}:${line}: ${message}`)
    }
    const content = rendered?.wxml ?? renderedWxml.content
    if (record.injectionWxml === content || (record.injectionWxml === undefined && content === renderedWxml.content)) return
    await writeFile(getOutputPath(file, input, output).replace(/\.vue$/, '.wxml'), content)
    record.injectionWxml = content
  }))
}
