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
    context.providedValues ??= {}
    for (const item of provides) {
      let expression = item.expression
      if (item.valueKind === 'static' && typeof item.staticValue !== 'string') {
        const dataKey = `__provide_${item.key.replace(/[^a-zA-Z0-9_]/g, '_')}`
        context.data[dataKey] = item.staticValue
        expression = dataKey
      }
      context.providedValues[item.key] = {
        key: item.key,
        valueKind: item.valueKind,
        expression,
        ...(item.staticValue !== undefined && { staticValue: item.staticValue })
      }
    }
  }

  if (injects?.length && !context.isPage) {
    context.injectedValues ??= {}
    let needsInitialSync = false

    for (const inj of injects) {
      context.injectedValues[inj.key] = inj
      context.props[inj.propName] = {
        type: inferMiniProgramPropType(inj.defaultValue),
        default: inj.defaultValue !== undefined ? inj.defaultValue : null,
        required: false
      }
      context.computed[inj.variable] = {
        getter: `return this.properties.${inj.propName}`
      }
      context.reactiveVariables?.set(inj.variable, {
        name: inj.variable,
        type: 'computed',
        initialValue: `return this.properties.${inj.propName}`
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
    const attrValue = entry.valueKind === 'static' && typeof entry.staticValue === 'string'
      ? entry.staticValue.replace(/"/g, '&quot;')
      : `{{${entry.expression}}}`
    return { propName, rendered: `${propName}="${attrValue}"` }
  })

  let output = wxml
  for (const tag of tagNames) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const tagRegex = new RegExp(`<(${escaped})(\\s[^<>]*?)?(\\s*/?)>`, 'g')
    output = output.replace(tagRegex, (_match, name: string, rawAttrs: string = '', close: string) => {
      const toAdd = attrsList
        .filter(({ propName }) => !new RegExp(`\\b${propName}\\s*=`).test(rawAttrs))
        .map(({ rendered }) => rendered)
      if (!toAdd.length) return _match
      return `<${name}${rawAttrs} ${toAdd.join(' ')}${close}>`
    })
  }

  return output
}
