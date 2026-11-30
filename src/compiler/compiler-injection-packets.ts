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
): Promise<boolean> {
  const records = [...pages, ...components]
  const hasProviders = records.some(([, record]) => record.context.providedValues)
  const children = new Map<string, Map<string, string>>()
  const parents = new Map<string, Set<string>>()
  const needsPacket = new Set([...components].filter(([, record]) => record.context.injectedValues).map(([file]) => file))
  let needsSharedRuntime = Boolean(singleFile && records.some(([, { context }]) =>
    Object.values(context.providedValues ?? {}).some(provide => provide.valueKind === 'function')
  ))
  for (const [file, { context, renderedWxml, fallthroughWxml }] of records) {
    if (!renderedWxml) continue
    const local = new Map<string, string>()
    for (const [name, source] of context.components) {
      const target = resolve(dirname(file), pathResolver.resolveAlias(source).replace(/(?:\.vue)?$/, '.vue'))
      if (components.has(target)) local.set(kebabCase(name), target)
    }
    children.set(file, local)
    if (context.isPage) continue
    const { forwarded } = injectProvidedAttrsToWxml(fallthroughWxml ?? renderedWxml.content, context, new Set(local.keys()))
    for (const tag of forwarded) {
      const target = local.get(tag)!
      const parentFiles = parents.get(target) ?? new Set<string>()
      parentFiles.add(file)
      parents.set(target, parentFiles)
    }
  }
  for (const dependent of needsPacket) {
    for (const parent of parents.get(dependent) ?? []) needsPacket.add(parent)
  }
  await Promise.all(records.map(async ([file, record]) => {
    const { context, renderedWxml } = record
    const needsProperty = !context.isPage && needsPacket.has(file)
    if (needsProperty !== Object.hasOwn(context.props, NATIVE_INJECT_PROPERTY) && singleFile && singleFile !== file) {
      needsSharedRuntime = true
    }
    if (needsProperty) enableInjectionPacket(context)
    else delete context.props[NATIVE_INJECT_PROPERTY]
    if (!renderedWxml) return
    const targets = new Set([...(children.get(file) ?? [])].filter(([, child]) => needsPacket.has(child)).map(([tag]) => tag))
    const rendered = injectProvidedAttrsToWxml(record.fallthroughWxml ?? renderedWxml.content, context, targets)
    const authored = rendered.skipped.length ? injectProvidedAttrsToWxml(renderedWxml.source, context, targets).skipped : []
    for (const { tag, reason } of hasProviders && (!singleFile || singleFile === file) ? rendered.skipped : []) {
      const matchIndex = authored.findIndex(site => kebabCase(site.tag) === kebabCase(tag) && site.reason === reason)
      const site = matchIndex < 0 ? undefined : authored.splice(matchIndex, 1)[0]
      const line = site ? renderedWxml.line + renderedWxml.source.slice(0, site.offset).split('\n').length - 1 : undefined
      const childPath = children.get(file)?.get(kebabCase(tag))
      const injected = childPath ? components.get(childPath)?.context.injectedValues : undefined
      const keys = [...new Set(Object.values(injected ?? {}).map(inject => inject.key))]
      const suffix = keys.length ? `（注入键：${keys.map(key => JSON.stringify(key)).join('、')}）` : ''
      const location = reason === 'slot' ? '插槽中的' : '已声明 fmp-inject 的'
      const message = `provide/inject 降级: 无法安全透传到${location} <${site?.tag ?? tag}>${suffix}`
      warnings?.push({ file, message, ...(line !== undefined && { line }) })
      logger.warn(`${file}${line === undefined ? '' : ':' + line}: ${message}`)
    }
    const content = rendered.wxml
    if (record.injectionWxml === content || (record.injectionWxml === undefined && content === renderedWxml.content)) return
    await writeFile(getOutputPath(file, input, output).replace(/\.vue$/, '.wxml'), content)
    record.injectionWxml = content
  }))
  return needsSharedRuntime
}
