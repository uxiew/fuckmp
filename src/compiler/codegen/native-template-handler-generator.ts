/**
 * 原生模板事件处理器生成工具。
 */

import type { NativeModelHandler, TemplateTransformResult } from '@/transformer/template-transformer.js'
import type { TransformContext } from '@/types/compiler.js'
import type { IndexedModelSegment } from '@/transformer/vue-template-model-path.js'

/**
 * 生成页面模板派生的事件处理器。
 */
export function generateNativeTemplateHandlers(templateResult?: TemplateTransformResult): Record<string, string> {
  const handlers: Record<string, string> = Object.fromEntries(templateResult?.inlineUiEventHandlers ?? [])

  templateResult?.modelHandlers?.forEach(({ path, target, detailValue, trim, number, indexedSegments, uiValue, trimState, trimBlur, trimKeyCount }, handlerName) => {
    const [root, ...segments] = path.split('.')
    const write = indexedSegments ? generateIndexedModelWrite(indexedSegments, target) : target === 'model'
      ? `this.setData({ ${path}: value })
    this.triggerEvent('update:${path}', value)`
      : `this.${target === 'reactive' ? path : [root, 'value', ...segments].join('.')} = value`
    const dataset = 'event.currentTarget?.dataset?.fmpUiModelValue'
    const value = uiValue?.kind === 'constant' ? JSON.stringify(uiValue.value) : uiValue?.kind === 'prop' ? dataset
      : uiValue?.kind === 'indexInto' ? 'values[index]' : `event.detail${detailValue ? '.value' : ''}`
    const trimKeyFields = trimKeyCount
      ? ', ' + Array.from({ length: trimKeyCount }, (_, i) => `k${i}: index${i}`).join(', ')
      : ''
    const trimSync = trimState && !trimBlur ? `
    if (typeof _raw === 'string' && _raw.trim() !== _raw) {
      this.setData({ ${trimState}: { raw: _raw, trimmed: value${trimKeyFields} } })
    } else if (this.data?.${trimState} != null) {
      this.setData({ ${trimState}: null })
    }` : ''
    const blurReset = trimState && trimBlur ? `
    if (this.data?.${trimState} != null) this.setData({ ${trimState}: null })
    if (!event || !event.detail || !('value' in event.detail)) return` : ''
    handlers[handlerName] = `function(event) {${blurReset}${uiValue?.kind === 'indexInto' ? `
    const values = ${dataset}
    const rawIndex = event.detail?.value
    if (typeof rawIndex !== 'number' && (typeof rawIndex !== 'string' || !/^\\d+$/.test(rawIndex))) return
    const index = Number(rawIndex)
    if (!Array.isArray(values) || !Number.isInteger(index) || index < 0 || index >= values.length) return` : ''}${trimState && !trimBlur ? `
    const _raw = ${value}
    let value = _raw` : `
    ${trim || number ? 'let' : 'const'} value = ${value}`}${uiValue && uiValue.kind !== 'constant' ? `
    if (value === undefined) return` : ''}${trim ? `
    if (typeof value === 'string') value = value.trim()` : ''}${number ? `
    if (typeof value === 'string') {
      const parsed = parseFloat(value)
      if (!Number.isNaN(parsed)) value = parsed
    }` : ''}
    ${write}${trimSync}
  }`
  })

  return handlers
}

function generateIndexedModelWrite(segments: IndexedModelSegment[], target: NativeModelHandler['target']): string {
  const [root, ...members] = segments
  const lines = [`let node = this.${String(root)}${target === 'ref' ? '?.value' : ''}`]
  members.forEach((member, position) => {
    const last = position === members.length - 1
    let accessor: string
    lines.push("if (node == null || typeof node !== 'object') return")
    if (typeof member === 'string') {
      accessor = /^[A-Za-z_$][\w$]*$/.test(member) ? `.${member}` : `[${JSON.stringify(member)}]`
    } else {
      // 键的容器类型在运行期判定：数组只接受范围内整数（setData 路径为 [n]），对象接受字符串/数字键（路径为 .n）。
      let key: string
      if (typeof member === 'number') {
        key = `index${member}`
        lines.push(`const ${key} = event.currentTarget?.dataset?.fmpModelI${member}`)
      } else {
        key = String(member.constant)
      }
      lines.push(`if (Array.isArray(node) ? !Number.isInteger(${key}) || ${key} < 0 || ${key} >= node.length : ` +
        `(typeof ${key} !== 'string' && typeof ${key} !== 'number') || ['__proto__', 'constructor', 'prototype'].includes(${key})) return`)
      accessor = `[${key}]`
    }
    lines.push(last ? `node${accessor} = value` : `node = node${accessor}`)
  })
  return lines.join('\n    ')
}

export function generateComponentEmitMethods(emits: string[]): Record<string, string> {
  return Object.fromEntries(emits.map(event => {
    const suffix = event.split(/[^a-zA-Z0-9]+/).filter(Boolean)
      .map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('')
    return [`_emit${suffix}`, `function(detail) { this.triggerEvent('${event.replace(/['\\]/g, '\\$&')}', detail) }`]
  }))
}

/**
 * 生成 computed 运行时方法和更新入口。
 */
export function generateComputedRuntimeMethods(computed: TransformContext['computed'] = {}): Record<string, string> {
  const methods: Record<string, string> = {}
  const computedKeys = Object.keys(computed)

  computedKeys.forEach(name => {
    const { getter = 'return null', setter } = computed[name] ?? {}
    methods[`_computed_${name}`] = `function() {
    ${getter}
  }`
    if (setter) methods[`_setComputed_${name}`] = setter
  })

  methods._updateComputed = computedKeys.length > 0
    ? `function(changes) {
    const table = ${JSON.stringify(computedKeys.map(key => [key, computed[key]?.dependencies ?? null]))};
    const writes = changes?.map(key => key.replace(/\\[(\\d+)\\]/g, '.$1'));
    const affected = deps => !deps || writes.some(write => deps.some(dep =>
      dep === write || dep.startsWith(write + '.') || write.startsWith(dep + '.')
    ));
    if (writes) {
      for (const [key, deps] of table) {
        if (this[key]?._isComputed && affected(deps)) this[key]._dirty = true;
      }
    }
    const patch = {};
    for (const [key, deps] of table) {
      const computed = this[key];
      if (computed?._isComputed) {
        void computed.value;
      } else if (!writes || affected(deps)) {
        const value = this['_computed_' + key]();
        if ((value !== null && typeof value === 'object') || !Object.is(this.data?.[key], value)) patch[key] = value;
      }
    }
    if (Object.keys(patch).length) (this._setComputedData || this.setData).call(this, patch);
  }`
    : `function() {
    // 没有计算属性需要更新
  }`

  return methods
}
