import { dirname, resolve } from 'node:path'
import type { CompileResult, TransformContext } from '@/types/index.js'
import type { PathResolver } from '@/utils/index.js'
import { logger } from '@/utils/index.js'
import { ATTR_CLASS, encodeNativeAttrName, isReadableNativeAttr, nativeAttrProperty, nonFallthroughAttr } from '@/utils/native-attrs.js'
import { kebabCase } from '@/generator/shared-generator-utils.js'
import type { TemplateTransformResult } from '@/transformer/template-transformer.js'
import { bindWxmlLiteral, finalizeWxmlLiterals, renderWxmlString } from '@/transformer/wxml-literals.js'
import { mergeCallSiteHostStyle, resolveCallSiteHostStyle } from './compiler-host-style.js'
import type { CompiledRuntimeRecord } from './compiler-runtime-utils.js'

interface Site {
  tag: string
  start: number
  end: number
  close: string
  attrs: Map<string, string | null>
  refClass?: string
  scopeClass?: string
}

interface Unit {
  file: string
  record: CompiledRuntimeRecord
  sites: Site[]
  root?: Site
  attrs: Set<string>
  events: Set<string>
  children: Map<string, Unit>
}

const eventBinding = /^(capture-)?(bind|catch):?([\w:-]+)$/
const leafless = new Set(['block', 'template', 'slot', 'import', 'include'])

export function refreshNativeAttrs(
  pages: ReadonlyMap<string, CompiledRuntimeRecord>,
  components: ReadonlyMap<string, CompiledRuntimeRecord>,
  pathResolver: PathResolver,
  warnings?: CompileResult['warnings'],
  singleFile?: string
): boolean {
  const units = new Map<string, Unit>()
  const boxedAttrs = new Set<string>()
  for (const [file, record] of [...pages, ...components]) {
    for (const name of record.context.nativeAttrs?.keys ?? []) {
      if (!isReadableNativeAttr(name)) boxedAttrs.add(name)
    }
    const refs = new Set(record.template?.nativeTemplateRefs?.filter(ref => ref.component).map(ref => ref.selector.slice(1)))
    const { sites, root } = scanSites(record.renderedWxml?.content ?? '', refs)
    units.set(file, { file, record, sites, ...(root && { root }), attrs: new Set(), events: new Set(), children: new Map() })
  }
  for (const unit of units.values()) {
    for (const [name, source] of unit.record.context.components) {
      if (unit.record.template?.uiNativeComponents?.has(name)) continue
      const target = resolve(dirname(unit.file), pathResolver.resolveComponentPath(unit.file, source) + '.vue')
      const child = components.has(target) && units.get(target)
      if (child) unit.children.set(kebabCase(name), child)
    }
  }
  const report = (unit: Unit, detail: string) => {
    if (singleFile && singleFile !== unit.file) return
    const message = `attrs 透传降级: ${detail}`
    warnings?.push({ file: unit.file, message })
    logger.warn(`${unit.file}: ${message}`)
  }
  let changed = true
  while (changed) {
    changed = false
    for (const unit of units.values()) {
      for (const site of unit.sites) {
        const target = unit.children.get(site.tag)
        if (!target) continue
        const attrs = [...site.attrs.keys()].filter(name => name !== 'class' || authoredClass(site) !== undefined)
        if (unit.root === site && inherits(unit)) {
          attrs.push(...unit.attrs, ...Array.from(unit.events, event => 'bind:' + event))
        }
        for (const attr of attrs) {
          if (nonFallthroughAttr.test(attr)) continue
          const event = findEventBinding(attr, boxedAttrs)?.[3]
          if (event ? !inherits(target) || declaredEvent(target, event) : !acceptsAttr(target, attr)) continue
          const values = event ? target.events : target.attrs
          const name = event ?? attr
          if (!values.has(name)) {
            values.add(name)
            changed = true
          }
        }
      }
    }
  }

  let regenerateOthers = false
  for (const unit of units.values()) {
    const { context, renderedWxml } = unit.record
    const previous = context.nativeFallthrough
    const options: NonNullable<TransformContext['nativeFallthrough']> = { props: {}, methods: {}, externalClasses: [] }
    context.nativeFallthrough = options
    if (!context.isPage) {
      for (const name of new Set([...unit.attrs, ...context.nativeAttrs?.keys ?? []])) {
        if (name === 'class' && inherits(unit)) options.externalClasses.push(ATTR_CLASS)
        if (name !== 'class' || context.nativeAttrs?.keys.has(name)) {
          options.props[nativeAttrProperty(name)] = boxedAttrs.has(name) ? { type: Object, default: {} }
            : name === 'style' || name === 'class' ? { type: String, default: '' } : { type: null, default: null }
        }
      }
    }
    if (renderedWxml) {
      const wxml = renderUnit(unit, boxedAttrs, report)
      if (singleFile && singleFile !== unit.file && wxml !== unit.record.fallthroughWxml) regenerateOthers = true
      unit.record.fallthroughWxml = wxml
    }
    if (singleFile && singleFile !== unit.file &&
      JSON.stringify(previous) !== JSON.stringify(context.nativeFallthrough)) regenerateOthers = true
  }
  return regenerateOthers
}

function inherits(unit: Unit): boolean {
  return !!unit.root && !unit.record.context.isPage && unit.record.context.defineOptions?.inheritAttrs !== false
}

function acceptsAttr(unit: Unit, name: string): boolean {
  if (declaredAttr(unit, name)) return false
  return inherits(unit) || !!unit.record.context.nativeAttrs?.keys.has(name)
}

function declaredAttr(unit: Unit, name: string): boolean {
  return Object.keys(unit.record.context.props).some(prop => prop === name || kebabCase(prop) === name)
}

function booleanAttr(unit: Unit, name: string): boolean {
  const prop = Object.entries(unit.record.context.props).find(([key]) => key === name || kebabCase(key) === name)?.[1]
  return !!prop && typeof prop !== 'function' && (prop.type === Boolean || prop.type === 'Boolean' || prop.declaredModelType === Boolean)
}

function declaredEvent(unit: Unit, event: string): string | undefined {
  const { emits } = unit.record.context
  return emits.some(emit => emit === event || kebabCase(emit) === event) ? event :
    event === 'tap' ? emits.find(emit => emit === 'click') : undefined
}

function forwardedEvent(event: string): string {
  return 'fmpattrs' + encodeNativeAttrName(event)
}

function findEventBinding(name: string, boxedAttrs: ReadonlySet<string>): RegExpExecArray | null {
  return boxedAttrs.has(name) ? null : eventBinding.exec(name)
}

function renderUnit(unit: Unit, boxedAttrs: ReadonlySet<string>, report: (unit: Unit, detail: string) => void): string {
  const { record, root } = unit
  const base = record.renderedWxml?.content ?? ''
  const result: TemplateTransformResult = { wxml: '', components: new Set(), eventHandlers: new Map() }
  const modules = new Set(Array.from(base.matchAll(/<wxs\b[^>]*?\bmodule="([^"]+)"/g), match => match[1]!))
  let module = 'fmpAttrs'
  for (let i = 2; modules.has(module); i++) module = 'fmpAttrs' + i
  modules.add(module)
  const context = { ...record.context, templateWxsModules: modules }
  const helper = new Set<'scalar' | 'prefer' | 'box' | 'preferDefined'>()
  const string = (value: string) => renderWxmlString(value, result, context)
  const expression = (value: string) => {
    const parts = value.split(/(\{\{[\s\S]*?}})/).filter(Boolean)
    return parts.map(part => part.startsWith('{{') ? `(${part.slice(2, -2)})` : string(part)).join(' + ') || "''"
  }
  const bind = (value: string) => '{{' + value + '}}'
  const warn = new Set<string>()
  const patches = unit.sites.flatMap(site => {
    const target = unit.children.get(site.tag)
    const isRoot = site === root && inherits(unit)
    if (!target && !isRoot) return []
    const attrs = new Map(site.attrs)
    if (site.refClass || site.scopeClass) {
      const authored = authoredClass(site)
      if (authored !== undefined) attrs.set('class', authored)
      else attrs.delete('class')
    }
    if (isRoot) {
      for (const name of unit.attrs) {
        const existing = attrs.get(name) ?? ''
        let prop = nativeAttrProperty(name)
        const boxed = boxedAttrs.has(name)
        if (boxed) {
          prop += '.value'
          if (!target) {
            helper.add('scalar')
            prop = `${module}.scalar(${prop})`
          }
        }
        if (name === 'class') {
          attrs.set(name, [existing, ATTR_CLASS].filter(Boolean).join(' '))
        } else if (name === 'style') {
          attrs.set(name, existing ? existing + (existing.endsWith(';') ? '' : ';') + bind(prop) : bind(prop))
        } else if (attrs.has(name)) {
          const preference = boxed && target ? 'preferDefined' : 'prefer'
          helper.add(preference)
          attrs.set(name, bind(`${module}.${preference}(${prop}, ${expression(existing)})`))
        } else attrs.set(name, bind(prop))
      }
      for (const event of unit.events) {
        const name = [...attrs.keys()].find(key => findEventBinding(key, boxedAttrs)?.[3] === event) ?? 'bind:' + event
        const own = attrs.get(name)
        const method = '_fmpAttrsEvent_' + encodeNativeAttrName(event)
        const detail = target ? 'event.detail' : 'event'
        record.context.nativeFallthrough!.methods[method] = `function(event) {
          ${own ? `this[${JSON.stringify(own)}](event);` : ''}
          this.triggerEvent(${JSON.stringify(forwardedEvent(event))}, ${detail});
        }`
        attrs.set(name, method)
      }
    }
    if (target) {
      for (const [name, value] of [...attrs]) {
        if (nonFallthroughAttr.test(name)) continue
        const binding = findEventBinding(name, boxedAttrs)
        const event = binding?.[3]
        if (event) {
          const declared = declaredEvent(target, event)
          if (declared) {
            if (declared !== event) {
              attrs.delete(name)
              attrs.set(name.slice(0, -event.length) + declared, value)
            }
          } else if (inherits(target)) {
            if (binding?.[1] || binding?.[2] === 'catch') warn.add(`<${site.tag}> 的 ${name} 只拦截转发事件，不能拦截内部原生事件`)
            attrs.delete(name)
            let listener = value
            if (value && !record.template?.datasetEventHandlers?.has(value)) {
              const method = record.context.methods[value]
              if (method && typeof method === 'object' && 'body' in method && typeof method.body === 'string') {
                listener = '_fmpAttrsListen_' + encodeNativeAttrName(value)
                record.context.nativeFallthrough!.methods[listener] =
                  `function(event) { return (${method.body}).call(this, event.detail); }`
              }
            }
            attrs.set(name.slice(0, -event.length) + forwardedEvent(event), listener)
          } else if (target.record.context.defineOptions?.inheritAttrs === false) {
            attrs.delete(name)
          } else {
            warn.add(`<${site.tag}> 没有可确定的单根，无法转发 ${name}`)
          }
          continue
        }
        if (declaredAttr(target, name)) {
          if (booleanAttr(target, name) && (value == null || value === '' || value === name)) attrs.set(name, bind('true'))
          else if (value == null) attrs.set(name, '')
          continue
        }
        if (!acceptsAttr(target, name)) {
          if (target.record.context.defineOptions?.inheritAttrs === false) attrs.delete(name)
          else warn.add(`<${site.tag}> 没有可确定的单根，无法转发 ${name}`)
          continue
        }
        attrs.delete(name)
        if (name === 'class' && inherits(target)) attrs.set(ATTR_CLASS, value)
        if (name === 'class' && !target.record.context.nativeAttrs?.keys.has(name)) continue
        let next = value ?? bind('true')
        if (boxedAttrs.has(name)) {
          helper.add('box')
          next = bind(`${module}.box(${expression(value ?? '')})`)
        } else if (name !== 'style' && name !== 'class' && next.includes('{{')) {
          helper.add('scalar')
          next = bind(`${module}.scalar(${expression(next)})`)
        } else if (!next.includes('{{') && /[&<>]/.test(next)) {
          next = bind(bindWxmlLiteral(next, result, context))
        }
        attrs.set(kebabCase(nativeAttrProperty(name)), next)
      }
      const hostStyle = resolveCallSiteHostStyle(target.record.context, attrs, expression)
      if (hostStyle !== undefined) {
        attrs.set('style', mergeCallSiteHostStyle(hostStyle, attrs.get('style')))
      }
    }
    if (site.refClass || site.scopeClass) {
      const merged = [site.refClass, attrs.get('class'), site.scopeClass].filter(Boolean).join(' ')
      if (merged) attrs.set('class', merged)
    }
    if ([...attrs].every(([key, value]) => site.attrs.get(key) === value) && attrs.size === site.attrs.size) return []
    const rendered = Array.from(attrs, ([name, value]) => value === null ? name : `${name}="${value.replace(/"/g, '&quot;')}"`).join(' ')
    return [{ start: site.start, end: site.end, value: `<${site.tag}${rendered ? ' ' + rendered : ''}${site.close ? ' /' : ''}>` }]
  })
  warn.forEach(message => report(unit, message))
  let wxml = base
  for (const { start, end, value } of patches.reverse()) wxml = wxml.slice(0, start) + value + wxml.slice(end)
  if (helper.size) {
    const scalar = helper.has('scalar') ? "function scalar(value) { var kind = typeof value; return kind === 'string' || kind === 'number' || kind === 'boolean' ? value : null; }\n" : ''
    const prefer = helper.has('prefer') ? "function prefer(value, own) { return value === null || value === undefined ? own : value; }\n" : ''
    const box = helper.has('box') ? "function box(value) { return { value: value }; }\n" : ''
    const preferDefined = helper.has('preferDefined') ? "function preferDefined(value, own) { return value === undefined ? own : value; }\n" : ''
    wxml = `<wxs module="${module}">\n${scalar}${prefer}${box}${preferDefined}module.exports = { ${[...helper].map(key => `${key}: ${key}`).join(', ')} };\n</wxs>\n` + wxml
  }
  return patches.length ? finalizeWxmlLiterals(wxml, result, context) : wxml
}

function scanSites(wxml: string, refs: ReadonlySet<string>): { sites: Site[]; root?: Site } {
  const stack: string[] = []
  const roots: Site[] = []
  const sites: Site[] = []
  let text = false
  let offset = 0
  const tags = /<!--[\s\S]*?-->|<wxs\b(?:[^"'<>]|"[^"]*"|'[^']*')*?(?<!\/)>[\s\S]*?<\/wxs\s*>|<\/?(\w[\w-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*?)\s*(\/?)>/g
  for (const match of wxml.matchAll(tags)) {
    const [value, tag, attrs, close = ''] = match
    if (!stack.length && wxml.slice(offset, match.index).trim()) text = true
    offset = match.index + value.length
    if (!tag || tag === 'wxs') continue
    if (value.startsWith('</')) {
      const index = stack.lastIndexOf(tag)
      if (index !== -1) stack.length = index
      continue
    }
    const parsed = new Map<string, string | null>()
    for (const attr of (attrs ?? '').matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) {
      parsed.set(attr[1]!, attr[2] ?? attr[3] ?? null)
    }
    const site: Site = { tag, start: match.index, end: offset, close, attrs: parsed }
    const rawClass = parsed.get('class')
    const scopeMatch = rawClass ? /(?:^|\s)(fmp-scope-[\w-]+)$/.exec(rawClass) : null
    if (scopeMatch) site.scopeClass = scopeMatch[1]!
    const withoutScope = scopeMatch && rawClass ? rawClass.slice(0, scopeMatch.index).trimEnd() : rawClass
    const marker = withoutScope?.split(' ', 1)[0]
    if (marker && refs.has(marker)) site.refClass = marker
    sites.push(site)
    if (!stack.length && tag !== 'import' && !(tag === 'template' && parsed.has('name'))) roots.push(site)
    if (!close) stack.push(tag)
  }
  const only = roots.length === 1 ? roots[0] : undefined
  const root = only && !text && !wxml.slice(offset).trim() && !leafless.has(only.tag) && !only.attrs.has('wx:for') ? only : undefined
  return { sites, ...(root && { root }) }
}

function authoredClass(site: Site): string | undefined {
  let value = site.attrs.get('class')
  if (value == null) return undefined
  if (site.scopeClass && value.endsWith(site.scopeClass)) {
    value = value.slice(0, value.length - site.scopeClass.length).trimEnd()
  }
  if (site.refClass && (value === site.refClass || value.startsWith(site.refClass + ' '))) {
    value = value.slice(site.refClass.length).trimStart()
  }
  return value || undefined
}
