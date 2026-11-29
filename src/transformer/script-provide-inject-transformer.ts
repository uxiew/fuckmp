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
    for (const item of provides) {
      let expression = item.expression
      if (item.valueKind === 'static') {
        let dataKey = `fmpProvide_${item.packetKey}`
        while (Object.hasOwn(context.data, dataKey) || context.setupInitializers?.has(dataKey)) dataKey += '_'
        context.data[dataKey] = item.staticValue
        expression = dataKey
      }
      providedValues[item.packetKey] = { ...item, expression }
    }
  }

  if (!injects?.length || context.isPage) return
  enableInjectionPacket(context)
  const injectedValues = context.injectedValues ??= Object.create(null) as NonNullable<TransformContext['injectedValues']>
  for (const inj of injects) {
    injectedValues[inj.variable] = inj
    const expression = buildNativeInjectRead(inj)
    context.computed[inj.variable] = { getter: `return ${expression}` }
    context.reactiveVariables?.set(inj.variable, {
      name: inj.variable,
      type: 'computed',
      initialValue: `() => ${expression}`
    })
  }
  const sync = "if (typeof this._updateComputed === 'function') { this._updateComputed(); }"
  context.lifecycle.attached = [sync, context.lifecycle.attached].filter(Boolean).join('\n')
}

export function injectProvidedAttrsToWxml(
  wxml: string,
  context: TransformContext
): { wxml: string; skipped: Array<{ tag: string; offset: number; reason: 'slot' | 'attribute' }> } {
  const tagNames = new Set(Array.from(context.components.keys()).flatMap(name => [name, kebabCase(name)]))
  const skipped: ReturnType<typeof injectProvidedAttrsToWxml>['skipped'] = []
  const entries = Object.values(context.providedValues ?? {})
  if (!tagNames.size) return { wxml, skipped }

  const entriesArgs = entries.map(entry => `['${entry.packetKey}', ${entry.expression}]`)
  const expression = entries.length
    ? `fmpInjection.merge(${context.isPage ? 'null' : NATIVE_INJECT_PROPERTY}, [${entriesArgs.join(', ')}])`
    : NATIVE_INJECT_PROPERTY
  const stack: string[] = []
  let insertions = 0
  const output = wxml.replace(/<!--[\s\S]*?-->|<wxs\b(?:[^"'<>]|"[^"]*"|'[^']*')*?(?<!\/)>[\s\S]*?<\/wxs\s*>|<\/?(\w[\w-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*?)\s*(\/?)>/g,
    (match, tag: string | undefined, attrs: string, close: string, offset: number) => {
      if (!tag) return match
      if (match.startsWith('</')) {
        const index = stack.lastIndexOf(tag)
        if (index !== -1) stack.length = index
        return match
      }
      const isComponent = tagNames.has(tag)
      const inSlot = stack.some(ancestor => tagNames.has(ancestor))
      if (!close) stack.push(tag)
      if (!isComponent) return match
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
      insertions++
      return `<${tag}${attrs} ${NATIVE_INJECT_ATTRIBUTE}="{{${expression}}}"${close}>`
    })
  const merge = `<wxs module="fmpInjection">
function merge(parent, own) {
  var keys = [];
  var result = { fmpKeys: keys };
  var seen = {};
  if (parent && parent.fmpKeys) {
    for (var i = 0; i < parent.fmpKeys.length; i++) {
      var key = parent.fmpKeys[i];
      keys.push(key);
      seen[key] = true;
      result[key] = parent[key];
    }
  }
  for (var j = 0; j < own.length; j++) {
    var ownKey = own[j][0];
    if (!seen[ownKey]) keys.push(ownKey);
    result[ownKey] = own[j][1];
  }
  return result;
}
module.exports = { merge: merge };
</wxs>
`
  return { wxml: insertions && entries.length ? merge + output : output, skipped }
}
