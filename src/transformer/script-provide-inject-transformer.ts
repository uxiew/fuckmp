/**
 * 静态父子组件范围的 provide / inject 原生转换工具。
 */

import type { NativeInjectSpec, NativeProvideSpec } from '@/parser/script-provide-inject-utils.js'
import { provideInjectPropName } from '@/parser/script-provide-inject-utils.js'
import type { TransformContext } from '@/types/index.js'

function inferMiniProgramPropType(value: unknown): string {
  if (typeof value === 'string') return 'String'
  if (typeof value === 'number') return 'Number'
  if (typeof value === 'boolean') return 'Boolean'
  if (Array.isArray(value)) return 'Array'
  return 'Object'
}

function toKebabCase(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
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
      if (item.valueKind === 'static' && (typeof item.staticValue !== 'string' || item.staticValue.includes('{{'))) {
        let dataKey = provideInjectPropName(item.key).replace(/^__inject_/, '__provide_')
        while (Object.hasOwn(context.data, dataKey) || context.setupInitializers?.has(dataKey)) dataKey += '_'
        context.data[dataKey] = item.staticValue
        expression = dataKey
      }
      providedValues[item.key] = {
        key: item.key,
        valueKind: item.valueKind,
        expression,
        ...(item.staticValue !== undefined && { staticValue: item.staticValue })
      }
    }
  }

  if (injects?.length && !context.isPage) {
    const injectedValues = context.injectedValues ??= Object.create(null) as NonNullable<TransformContext['injectedValues']>
    let needsInitialSync = false

    for (const inj of injects) {
      injectedValues[inj.variable] = inj
      context.props[inj.propName] = {
        type: inj.defaultValue === undefined ? null : inferMiniProgramPropType(inj.defaultValue),
        default: inj.defaultValue !== undefined ? inj.defaultValue : null,
        required: false
      }
      context.computed[inj.variable] = {
        getter: `return this.properties.${inj.propName}`
      }
      context.reactiveVariables?.set(inj.variable, {
        name: inj.variable,
        type: 'computed',
        initialValue: `() => this.properties.${inj.propName}`
      })
      context.watch[inj.propName] = `function() {
    if (typeof this._updateComputed === 'function') {
      this._updateComputed();
    }
    if (typeof this._runWatchers === 'function') {
      this._runWatchers();
    }
  }`
      needsInitialSync = true
    }

    if (needsInitialSync) {
      context.lifecycle.attached = context.lifecycle.attached
        ? `if (typeof this._updateComputed === 'function') { this._updateComputed(); }\n${context.lifecycle.attached}`
        : 'if (typeof this._updateComputed === \'function\') { this._updateComputed(); }'
    }
  }
}

/**
 * 将父组件/页面中静态 provide 的值作为原生属性透传到模板中已注册的子组件标签上。
 */
export function injectProvidedAttrsToWxml(
  wxml: string,
  providedValues: NonNullable<TransformContext['providedValues']>,
  components: TransformContext['components']
): string {
  const entries = Object.values(providedValues)
  if (!entries.length || !components.size) return wxml

  const tagNames = new Set<string>()
  for (const name of components.keys()) {
    tagNames.add(name)
    tagNames.add(toKebabCase(name))
  }

  const attrsList = entries.map(entry => {
    const propName = provideInjectPropName(entry.key)
    const attrValue = entry.valueKind === 'static' && typeof entry.staticValue === 'string' && !entry.expression
      ? entry.staticValue.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      : `{{${entry.expression}}}`
    return { propName, rendered: `${propName}="${attrValue}"` }
  })

  return wxml.replace(/<!--[\s\S]*?-->|<(\w[\w-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*?)\s*(\/?)>/g, (match, name: string | undefined, attrs: string, close: string) => {
    if (!name || !tagNames.has(name)) return match
    const tokens = attrs.match(/"[^"]*"|'[^']*'|[^\s"'=]+|=/g) ?? []
    const toAdd = attrsList
      .filter(({ propName }) => !tokens.some((token, index) => token === propName && tokens[index - 1] !== '='))
      .map(({ rendered }) => rendered)
    return toAdd.length ? `<${name}${attrs} ${toAdd.join(' ')}${close}>` : match
  })
}
