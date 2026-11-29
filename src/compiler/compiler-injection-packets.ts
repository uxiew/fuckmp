import { dirname, resolve } from 'node:path'
import type { CompileResult } from '@/types/index.js'
import { getOutputPath, logger, writeFile, type PathResolver } from '@/utils/index.js'
import { kebabCase } from '@/generator/shared-generator-utils.js'
import { NATIVE_INJECT_PROPERTY } from '@/parser/script-provide-inject-utils.js'
import { enableInjectionPacket, injectProvidedAttrsToWxml } from '@/transformer/script-provide-inject-transformer.js'
import type { CompiledRuntimeRecord } from './compiler-runtime-utils.js'

export async function refreshInjectionPackets(
  pages: ReadonlyMap<string, CompiledRuntimeRecord>,
  components: ReadonlyMap<string, CompiledRuntimeRecord>,
  input: string,
  output: string,
  pathResolver: PathResolver,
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
    const authored = rendered?.skipped.length ? injectProvidedAttrsToWxml(renderedWxml.source, context).skipped : []
    for (const { tag, reason } of rendered?.skipped ?? []) {
      const matchIndex = authored.findIndex(site => kebabCase(site.tag) === kebabCase(tag) && site.reason === reason)
      const site = matchIndex < 0 ? undefined : authored.splice(matchIndex, 1)[0]
      const line = site ? renderedWxml.line + renderedWxml.source.slice(0, site.offset).split('\n').length - 1 : undefined
      const keys = readComponentInjectKeys(tag, file, context.components, components, pathResolver)
      const suffix = keys.length ? `（注入键：${keys.map(key => JSON.stringify(key)).join('、')}）` : ''
      const location = reason === 'slot' ? '插槽中的' : '已声明 fmp-inject 的'
      const message = `provide/inject 降级: 无法安全透传到${location} <${site?.tag ?? tag}>${suffix}`
      warnings?.push({ file, message, ...(line !== undefined && { line }) })
      logger.warn(`${file}${line === undefined ? '' : ':' + line}: ${message}`)
    }
    const content = rendered?.wxml ?? renderedWxml.content
    if (record.injectionWxml === content || (record.injectionWxml === undefined && content === renderedWxml.content)) return
    await writeFile(getOutputPath(file, input, output).replace(/\.vue$/, '.wxml'), content)
    record.injectionWxml = content
  }))
}

function readComponentInjectKeys(
  tag: string,
  file: string,
  imports: ReadonlyMap<string, string>,
  components: ReadonlyMap<string, CompiledRuntimeRecord>,
  pathResolver: PathResolver
): string[] {
  const source = [...imports].find(([name]) => kebabCase(name) === kebabCase(tag))?.[1]
  if (!source) return []
  const path = resolve(dirname(file), pathResolver.resolveAlias(source))
  const child = components.get(path.endsWith('.vue') ? path : path + '.vue')
  return [...new Set(Object.values(child?.context.injectedValues ?? {}).map(inject => inject.key))]
}
