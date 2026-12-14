import {
  NATIVE_INJECT_ATTRIBUTE,
  NATIVE_INJECT_PROPERTY,
  buildNativeInjectRead,
  type NativeInjectSpec,
  type NativeProvideSpec
} from '@/parser/script-provide-inject-utils.js'
import type { TransformContext } from '@/types/index.js'
import type { NativeProvideMember } from '@/types/compiler.js'
import { kebabCase } from '@/generator/shared-generator-utils.js'

export function enableInjectionPacket(context: TransformContext): void {
  context.props[NATIVE_INJECT_PROPERTY] = { type: Object, default: {} }
}

export function applyNativeProvideInject(
  provides: NativeProvideSpec[] | undefined,
  injects: NativeInjectSpec[] | undefined,
  context: TransformContext
): void {
  const providers = [...new Map(provides?.map(spec => [spec.packetKey, spec])).values()].filter(spec => !spec.diagnosticOnly)
  if (providers.length) {
    const providedValues = context.providedValues ??= Object.create(null) as NonNullable<TransformContext['providedValues']>
    const methods: [string, string][] = []
    const tokens: string[] = []
    const reads: string[] = []
    for (const item of providers) {
      let expression = item.expression
      let packetExpression: string | undefined
      const live = item.valueKind === 'reactive' && (!item.readonlyRef || item.readonlyReactive || item.propInput)
      if (item.valueKind !== 'reactive' || live) {
        let dataKey = `fmpProvide_${item.packetKey}`
        while (Object.hasOwn(context.data, dataKey) || context.setupInitializers?.has(dataKey)) dataKey += '_'
        context.data[dataKey] = item.valueKind === 'static' ? item.staticValue : null
        if (item.valueKind === 'function') methods.push([dataKey, item.expression])
        if (item.valueKind === 'object' || live) tokens.push(dataKey)
        if (live) packetExpression = dataKey
        else expression = dataKey
      }
      reads.push(`case ${JSON.stringify(item.packetKey)}: return ${providedReadExpression({ ...item, expression: item.valueKind === 'static' ? expression : item.expression })};`)
      providedValues[item.packetKey] = { ...item, expression, ...(packetExpression && { packetExpression }) }
    }
    const params = providers.some(item => item.valueKind === 'reactive' && !item.readonlyRef)
      ? ['key', 'forWrite'] : ['key']
    context.methods._fmpReadProvide = {
      params, isAsync: false, body: `function(${params.join(', ')}) {\n  switch (key) {\n    ${reads.join('\n    ')}\n  }\n  return undefined;\n}`
    }
    if (methods.length || tokens.length) {
      const mount = context.isPage ? 'onLoad' : 'attached'
      const unmount = context.isPage ? 'onUnload' : 'detached'
      const register = [
        methods.length ? `__fmpComposition.registerProvides(this, ${JSON.stringify(methods)});` : '',
        tokens.length ? `__fmpComposition.registerProviderTokens(this, ${JSON.stringify(tokens)});` : ''
      ].filter(Boolean).join('\n')
      const unregister = `__fmpComposition.unregisterProvides(this, ${JSON.stringify([...methods.map(([key]) => key), ...tokens])});`
      context.lifecycle[mount] = [register, context.lifecycle[mount]].filter(Boolean).join('\n')
      context.lifecycle[unmount] = context.lifecycle[unmount]
        ? `try {\n${context.lifecycle[unmount]}\n} finally { ${unregister} }`
        : unregister
    }
  }

  if (!injects?.length) return
  if (!context.isPage && injects.some(inj => !inj.fallbackOnly)) enableInjectionPacket(context)
  const defaultsToPrime: string[] = []
  for (const inj of injects) {
    if (!inj.fallbackOnly) {
      const injectedValues = context.injectedValues ??= Object.create(null) as NonNullable<TransformContext['injectedValues']>
      injectedValues[inj.variable] = inj
    }
    const expression = buildNativeInjectRead(inj)
    if (inj.defaultGetter) {
      context.methods[`_fmpDefault_${inj.variable}`] = {
        params: [], isAsync: false, body: `function() { return (${inj.defaultGetter}); }`
      }
      defaultsToPrime.push(`${expression};`)
    }
    context.computed[inj.variable] = { getter: `return ${expression}` }
    context.reactiveVariables?.set(inj.variable, {
      name: inj.variable,
      type: 'computed',
      initialValue: `() => ${expression}`
    })
  }
  if (defaultsToPrime.length) {
    context.methods._fmpPrimeInject = { params: [], isAsync: false, body: `function() { ${defaultsToPrime.join(' ')} }` }
  }
  const sync = "this.__fmpInjectDetached = false; if (typeof this._updateComputed === 'function') { this._updateComputed(); }"
  if (!context.isPage) context.lifecycle.attached = [sync, context.lifecycle.attached].filter(Boolean).join('\n')
}

function providedReadExpression(item: NativeProvideSpec): string {
  switch (item.valueKind) {
    case 'static': return item.staticValue && typeof item.staticValue === 'object'
      ? `this.data[${JSON.stringify(item.expression)}]` : JSON.stringify(item.staticValue ?? null)
    case 'reactive': {
      if (item.propInput === 'value') return `__fmpComposition.readonly(this.data[${JSON.stringify(item.expression)}], false)`
      const reader = item.readonlyRef && !item.readonlyReactive ? 'providedRef' : 'readReactiveProvide'
      const read = `__fmpComposition.${reader}(this, ${JSON.stringify(item.expression)}${item.readonlyRef ? '' : ', forWrite'})`
      return item.readonlyRef ? `__fmpComposition.readonly(${read}, ${item.readonlyRef === 's'})` : read
    }
    case 'function': return `this[${JSON.stringify(item.expression)}].bind(this)`
    case 'object': return `__fmpComposition.providedObject({ ${(item.members ?? []).map(member =>
      `${JSON.stringify(member.name)}: ${providedMemberExpression(member)}`).join(', ')} })`
  }
}

function providedMemberExpression(member: NativeProvideMember): string {
  switch (member.kind) {
    case 'static': return JSON.stringify(member.staticValue ?? null)
    case 'ref': return `__fmpComposition.providedRef(this, ${JSON.stringify(member.expression)})`
    case 'data': return `this.data[${JSON.stringify(member.expression)}]`
    case 'function': return `this[${JSON.stringify(member.expression)}].bind(this)`
  }
}

export function injectProvidedAttrsToWxml(
  wxml: string,
  context: TransformContext,
  targets: ReadonlySet<string>
): { wxml: string; skipped: Array<{ tag: string; offset: number; reason: 'slot' | 'attribute' }>; forwarded: Set<string> } {
  const tagNames = new Set(Array.from(context.components.keys(), kebabCase))
  const skipped: ReturnType<typeof injectProvidedAttrsToWxml>['skipped'] = []
  const forwarded = new Set<string>()
  const entries = Object.values(context.providedValues ?? {})
  if (!tagNames.size || !targets.size) return { wxml, skipped, forwarded }

  const entriesArgs = entries.map(entry => {
    const mark = entry.valueKind === 'function' ? ', true' : entry.valueKind === 'object' || entry.packetExpression ? ", 'o'" :
      entry.readonlyRef ? `, '${entry.readonlyRef}'` : ''
    return `['${entry.packetKey}', ${entry.packetExpression ?? entry.expression}${mark}]`
  })
  const expression = entries.length
    ? `fmpInjection.merge(${context.isPage ? 'null' : NATIVE_INJECT_PROPERTY}, [${entriesArgs.join(', ')}])`
    : NATIVE_INJECT_PROPERTY
  const stack: string[] = []
  const output = wxml.replace(/<!--[\s\S]*?-->|<wxs\b(?:[^"'<>]|"[^"]*"|'[^']*')*?(?<!\/)>[\s\S]*?<\/wxs\s*>|<\/?(\w[\w-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*?)\s*(\/?)>/g,
    (match, tag: string | undefined, attrs: string, close: string, offset: number) => {
      if (!tag) return match
      if (match.startsWith('</')) {
        const index = stack.lastIndexOf(tag)
        if (index !== -1) stack.length = index
        return match
      }
      if (!close) stack.push(tag)
      if (!targets.has(kebabCase(tag))) return match
      if (context.isPage && !entries.length) return match
      const tokens = attrs.match(/"[^"]*"|'[^']*'|[^\s"'=]+|=/g) ?? []
      if (tokens.some((token, index) => token === NATIVE_INJECT_ATTRIBUTE && tokens[index - 1] !== '=')) {
        skipped.push({ tag, offset, reason: 'attribute' })
        return match
      }
      forwarded.add(kebabCase(tag))
      return `<${tag}${attrs} ${NATIVE_INJECT_ATTRIBUTE}="{{${expression}}}"${close}>`
    })
  const merge = `<wxs module="fmpInjection">
function merge(parent, own) {
  var keys = [];
  var result = { fmpKeys: keys };
  var seen = {};
  var functions = parent && parent.fmpFunctions;
  var ownFunctions;
  if (parent && parent.fmpKeys) {
    for (var i = 0; i < parent.fmpKeys.length; i++) {
      var key = parent.fmpKeys[i];
      keys.push(key);
      seen[key] = true;
      result[key] = parent[key];
      if (functions && functions[key]) {
        if (!ownFunctions) ownFunctions = {};
        ownFunctions[key] = functions[key];
      }
    }
  }
  for (var j = 0; j < own.length; j++) {
    var ownKey = own[j][0];
    if (!seen[ownKey]) keys.push(ownKey);
    result[ownKey] = own[j][1];
    if (own[j][2] && !ownFunctions) ownFunctions = {};
    if (ownFunctions) ownFunctions[ownKey] = own[j][2] || false;
  }
  if (ownFunctions) result.fmpFunctions = ownFunctions;
  return result;
}
module.exports = { merge: merge };
</wxs>
`
  return { wxml: forwarded.size && entries.length ? merge + output : output, skipped, forwarded }
}
