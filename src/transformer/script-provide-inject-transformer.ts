import {
  NATIVE_INJECT_ATTRIBUTE,
  NATIVE_INJECT_PROPERTY,
  buildNativeInjectRead,
  type NativeInjectSpec,
  type NativeProvideSpec
} from '@/parser/script-provide-inject-utils.js'
import type { TransformContext } from '@/types/index.js'
import { kebabCase } from '@/generator/shared-generator-utils.js'

export function enableInjectionPacket(context: TransformContext): void {
  context.props[NATIVE_INJECT_PROPERTY] = { type: Object, default: {} }
}

export function applyNativeProvideInject(
  provides: NativeProvideSpec[] | undefined,
  injects: NativeInjectSpec[] | undefined,
  context: TransformContext
): void {
  if (provides?.length) {
    const providedValues = context.providedValues ??= Object.create(null) as NonNullable<TransformContext['providedValues']>
    const methods: [string, string][] = []
    for (const item of provides) {
      let expression = item.expression
      if (item.valueKind !== 'reactive') {
        let dataKey = `fmpProvide_${item.packetKey}`
        while (Object.hasOwn(context.data, dataKey) || context.setupInitializers?.has(dataKey)) dataKey += '_'
        context.data[dataKey] = item.valueKind === 'function' ? null : item.staticValue
        if (item.valueKind === 'function') methods.push([dataKey, item.expression])
        expression = dataKey
      }
      providedValues[item.packetKey] = { ...item, expression }
    }
    if (methods.length) {
      const mount = context.isPage ? 'onLoad' : 'attached'
      const unmount = context.isPage ? 'onUnload' : 'detached'
      const register = `__fmpComposition.registerProvides(this, ${JSON.stringify(methods)});`
      const unregister = `__fmpComposition.unregisterProvides(this, ${JSON.stringify(methods.map(([key]) => key))});`
      context.lifecycle[mount] = [register, context.lifecycle[mount]].filter(Boolean).join('\n')
      context.lifecycle[unmount] = context.lifecycle[unmount]
        ? `try {\n${context.lifecycle[unmount]}\n} finally { ${unregister} }`
        : unregister
    }
  }

  if (!injects?.length) return
  if (!context.isPage) enableInjectionPacket(context)
  const injectedValues = context.injectedValues ??= Object.create(null) as NonNullable<TransformContext['injectedValues']>
  const defaultsToPrime: string[] = []
  for (const inj of injects) {
    injectedValues[inj.variable] = inj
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
  const sync = "if (typeof this._updateComputed === 'function') { this._updateComputed(); }"
  if (!context.isPage) context.lifecycle.attached = [sync, context.lifecycle.attached].filter(Boolean).join('\n')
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

  const entriesArgs = entries.map(entry => `['${entry.packetKey}', ${entry.expression}${entry.valueKind === 'function' ? ', true' : ''}]`)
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
      const inSlot = stack.some(ancestor => tagNames.has(kebabCase(ancestor)))
      if (!close) stack.push(tag)
      if (!targets.has(kebabCase(tag))) return match
      if (inSlot) {
        skipped.push({ tag, offset, reason: 'slot' })
        return match
      }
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
        ownFunctions[key] = true;
      }
    }
  }
  for (var j = 0; j < own.length; j++) {
    var ownKey = own[j][0];
    if (!seen[ownKey]) keys.push(ownKey);
    result[ownKey] = own[j][1];
    if (own[j][2] && !ownFunctions) ownFunctions = {};
    if (ownFunctions) ownFunctions[ownKey] = !!own[j][2];
  }
  if (ownFunctions) result.fmpFunctions = ownFunctions;
  return result;
}
module.exports = { merge: merge };
</wxs>
`
  return { wxml: forwarded.size && entries.length ? merge + output : output, skipped, forwarded }
}
