import { dirname, resolve } from 'node:path'
import type { CompileResult } from '@/types/index.js'
import { getOutputPath, logger, writeFile, type PathResolver } from '@/utils/index.js'
import { kebabCase } from '@/generator/shared-generator-utils.js'
import { NATIVE_INJECT_PROPERTY } from '@/parser/script-provide-inject-utils.js'
import { enableInjectionPacket, injectProvidedAttrsToWxml } from '@/transformer/script-provide-inject-transformer.js'
import type { AppRuntimeRecord, CompiledRuntimeRecord } from './compiler-runtime-utils.js'
import { ReadonlyInjectWriteError } from './compiler-result-utils.js'

export async function refreshInjectionPackets(
  pages: ReadonlyMap<string, CompiledRuntimeRecord>,
  components: ReadonlyMap<string, CompiledRuntimeRecord>,
  input: string,
  output: string,
  pathResolver: PathResolver,
  warnings?: CompileResult['warnings'],
  singleFile?: string,
  app?: AppRuntimeRecord
): Promise<boolean> {
  const records = [...pages, ...components]
  const hasProviders = records.some(([, record]) => record.context.providedValues)
  const children = new Map<string, Map<string, string>>()
  const parents = new Map<string, Set<string>>()
  const needsPacket = new Set([...components].filter(([, record]) => record.context.injectedValues).map(([file]) => file))
  let needsSharedRuntime = Boolean(singleFile && records.some(([, { context }]) =>
    Object.values(context.providedValues ?? {}).some(provide => provide.valueKind === 'function' || provide.packetExpression)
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
  checkInjectWrites(records, components, children, app, warnings, singleFile)
  const privateNeeds = collectPrivateInjectionNeeds(components, children, needsPacket)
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
    if (!singleFile || singleFile === file) {
      for (const site of componentSites(renderedWxml.source, children.get(file), components)) {
        const keys = [...(privateNeeds.get(site.target) ?? [])]
          .filter(([key]) => site.enclosingProviders.has(key))
          .map(([, key]) => JSON.stringify(key))
        if (!keys.length) continue
        const line = renderedWxml.line + renderedWxml.source.slice(0, site.offset).split('\n').length - 1
        const message = `provide/inject 降级: <${site.tag}> 自身模板中的组件无法从插槽祖先读取注入键 ${keys.join('、')}`
        warnings?.push({ file, line, message })
        logger.warn(`${file}:${line}: ${message}`)
      }
    }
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

function checkInjectWrites(
  records: Array<[string, CompiledRuntimeRecord]>,
  components: ReadonlyMap<string, CompiledRuntimeRecord>,
  children: ReadonlyMap<string, Map<string, string>>,
  app?: AppRuntimeRecord,
  warnings?: CompileResult['warnings'],
  singleFile?: string
) {
  if (!records.some(([, { context }]) => context.injectedMemberWrites?.length || context.injectedValueWrites?.length)) return
  const incoming = new Map<string, Array<{ file: string; record: CompiledRuntimeRecord; enclosing: ReadonlySet<string> }>>()
  for (const [file, record] of records) {
    const rendered = record.renderedWxml
    if (!rendered) continue
    for (const site of componentSites(record.fallthroughWxml ?? rendered.content, children.get(file), components)) {
      const parents = incoming.get(site.target) ?? []
      parents.push({ file, record, enclosing: site.enclosingProviders })
      incoming.set(site.target, parents)
    }
  }
  function readonlyAt(file: string, record: CompiledRuntimeRecord, key: string, depth: number, ancestors: Set<string>): boolean {
    const blocks = (mark: 'r' | 's' | undefined) => mark === 'r' || mark === 's' && depth === 1
    if (record.context.isPage) return !record.independentRoot && blocks(app?.context?.readonlyProvideKeys?.get(key))
    if (ancestors.has(file)) return false
    const parents = incoming.get(file)
    const seen = new Set(ancestors).add(file)
    return !!parents?.every(parent => {
      if (parent.enclosing.has(key)) return false
      const own = parent.record.context.readonlyProvideKeys
      return own?.has(key) ? blocks(own.get(key)) : readonlyAt(parent.file, parent.record, key, depth, seen)
    })
  }
  function nonLiveAt(file: string, record: CompiledRuntimeRecord, key: string, ancestors: Set<string>): boolean {
    if (record.context.isPage) {
      const provided = app?.context?.providedValues?.[key]
      return !!record.independentRoot || provided?.valueKind !== 'reactive' || provided.nonRef === true
    }
    if (ancestors.has(file)) return false
    const seen = new Set(ancestors).add(file)
    return !!incoming.get(file)?.every(parent => {
      if (parent.enclosing.has(key)) return false
      const own = parent.record.context.providedValues?.[key]
      return own ? own.valueKind !== 'reactive' || own.nonRef === true : nonLiveAt(parent.file, parent.record, key, seen)
    })
  }
  for (const [file, record] of records) {
    for (const write of record.context.injectedMemberWrites ?? []) {
      if (readonlyAt(file, record, write.packetKey, write.depth, new Set())) {
        throw new ReadonlyInjectWriteError(record.context.filename, write.line, write.variable)
      }
    }
    if (!singleFile || singleFile === file) for (const { key, packetKey, line } of record.context.injectedValueWrites ?? []) {
      if (!nonLiveAt(file, record, packetKey, new Set())) continue
      const message = `注入键 ${JSON.stringify(key)} 没有实时 ref 提供方；.value 写入无效，请改用提供方的更新函数`
      warnings?.push({ file, line, message })
      logger.warn(`${file}:${line}: ${message}`)
    }
  }
}

function collectPrivateInjectionNeeds(
  components: ReadonlyMap<string, CompiledRuntimeRecord>,
  children: ReadonlyMap<string, Map<string, string>>,
  needsPacket: ReadonlySet<string>
): Map<string, Map<string, string>> {
  const graphs = [...components].flatMap(([file, record]) => {
    const rendered = record.renderedWxml
    if (!rendered || !needsPacket.has(file)) return []
    const sites = componentSites(record.fallthroughWxml ?? rendered.content, children.get(file), components)
      .filter(site => needsPacket.has(site.target))
    return [{ file, sites, provided: record.context.providedValues }]
  })
  const privateNeeds = new Map(graphs.map(({ file }) => [file, new Map<string, string>()]))
  let changed: boolean
  do {
    changed = false
    for (const { file, sites, provided } of graphs) {
      const needs = privateNeeds.get(file)!
      for (const { target, enclosingProviders } of sites) {
        const add = (packetKey: string, key: string) => {
          if (provided?.[packetKey] || enclosingProviders.has(packetKey) || needs.has(packetKey)) return
          needs.set(packetKey, key)
          changed = true
        }
        for (const { packetKey, key } of Object.values(components.get(target)?.context.injectedValues ?? {})) add(packetKey, key)
        privateNeeds.get(target)?.forEach((key, packetKey) => add(packetKey, key))
      }
    }
  } while (changed)
  return privateNeeds
}

function componentSites(
  template: string,
  children: ReadonlyMap<string, string> | undefined,
  components: ReadonlyMap<string, CompiledRuntimeRecord>
) {
  const sites: Array<{ tag: string; target: string; offset: number; enclosingProviders: ReadonlySet<string> }> = []
  if (!children?.size) return sites
  const stack: Array<{ tag: string; provided: string[] }> = []
  const tags = /<!--[\s\S]*?-->|<wxs\b(?:[^"'<>]|"[^"]*"|'[^']*')*?(?<!\/)>[\s\S]*?<\/wxs\s*>|<\/?(\w[\w-]*)(?:[^"'<>]|"[^"]*"|'[^']*')*>/g
  for (const match of template.matchAll(tags)) {
    const [markup, tag] = match
    if (!tag) continue
    if (markup.startsWith('</')) {
      let index = stack.length - 1
      while (index >= 0 && stack[index]?.tag !== tag) index--
      if (index >= 0) stack.length = index
      continue
    }
    const target = children.get(kebabCase(tag))
    if (target) sites.push({ tag, target, offset: match.index, enclosingProviders: new Set(stack.flatMap(site => site.provided)) })
    if (!markup.endsWith('/>')) stack.push({ tag, provided: Object.keys(target ? components.get(target)?.context.providedValues ?? {} : {}) })
  }
  return sites
}
