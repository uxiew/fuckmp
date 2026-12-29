/**
 * defineOptions 原生目标支持与降级工具。
 *
 * 原生微信小程序目标支持编译期静态擦除组件 `name`（静态非空字符串字面量）以及
 * `inheritAttrs: boolean`；其余无法在微信原生 Component/Page 合并等价表达的 Vue 选项输出明确降级诊断。
 */

import * as t from '@babel/types'
import { getStaticPropertyKey } from '@/parser/script-static-value.js'

export type DefineOptionsDegradeRecord = {
  unsupported: boolean
  strategy: 'degraded'
  target: 'miniprogram-native'
  keys: string[]
  unsupportedKeys: string[]
  reason: string
  inheritAttrs?: boolean
  name?: string
}

const DEFINE_OPTIONS_DEGRADE_REASON =
  'defineOptions declares Vue component options; native WeChat Mini Program Page/Component output has no reliable Vue option merging equivalent.'

/**
 * 创建 defineOptions 解析与降级记录。
 */
export function createDefineOptionsDegradeRecord(
  optionsArg: unknown,
  previousKeys: string[] = [],
  runtimeArg?: unknown,
  previousUnsupportedKeys: string[] = []
): DefineOptionsDegradeRecord {
  const astInspection = inspectRuntimeOptionsAst(runtimeArg)
  const currentKeys = astInspection ? astInspection.keys : extractOptionKeys(optionsArg)
  const keys = Array.from(new Set([...previousKeys, ...currentKeys]))

  const inheritAttrs = astInspection
    ? astInspection.inheritAttrs
    : optionsArg && typeof optionsArg === 'object' && 'inheritAttrs' in optionsArg && typeof optionsArg.inheritAttrs === 'boolean'
      ? optionsArg.inheritAttrs
      : undefined

  const componentName = astInspection
    ? astInspection.name
    : optionsArg && typeof optionsArg === 'object' && 'name' in optionsArg && typeof optionsArg.name === 'string' && optionsArg.name.trim() !== ''
      ? optionsArg.name
      : undefined

  const currentUnsupported = astInspection
    ? astInspection.unsupportedKeys
    : currentKeys.filter(key => {
        if (key === 'inheritAttrs') return typeof inheritAttrs !== 'boolean'
        if (key === 'name') return typeof componentName !== 'string'
        return true
      })

  const unsupportedKeys = Array.from(new Set([...previousUnsupportedKeys, ...currentUnsupported]))
  const invalidRoot = astInspection ? astInspection.invalidRoot : !currentKeys.length

  return {
    unsupported: invalidRoot || !keys.length || unsupportedKeys.length > 0,
    strategy: 'degraded',
    target: 'miniprogram-native',
    keys,
    unsupportedKeys,
    reason: DEFINE_OPTIONS_DEGRADE_REASON,
    ...(typeof inheritAttrs === 'boolean' && { inheritAttrs }),
    ...(typeof componentName === 'string' && { name: componentName })
  }
}

/**
 * 生成 defineOptions 在原生目标下的降级注释。
 */
export function generateDefineOptionsDegradeComment(options: Record<string, unknown>, targetLabel: string): string {
  if (!options?.unsupported) {
    return ''
  }

  const keys = Array.isArray(options.keys) && options.keys.length > 0
    ? options.keys.join(', ')
    : 'none'

  return `// defineOptions 降级：微信原生${targetLabel}目标没有完整 Vue component options 合并等价语义；不生成运行时桥接。
// defineOptions option keys: ${keys}

`
}

function inspectRuntimeOptionsAst(runtimeArg: unknown): {
  invalidRoot: boolean
  keys: string[]
  unsupportedKeys: string[]
  inheritAttrs?: boolean
  name?: string
} | undefined {
  if (!runtimeArg || typeof runtimeArg !== 'object' || !('type' in runtimeArg)) {
    return undefined
  }
  const node = runtimeArg as t.Node
  if (!t.isObjectExpression(node) || node.properties.length === 0) {
    return { invalidRoot: true, keys: [], unsupportedKeys: [] }
  }

  const keys: string[] = []
  const unsupportedKeys: string[] = []
  let inheritAttrs: boolean | undefined
  let name: string | undefined
  let invalidRoot = false

  for (const prop of node.properties) {
    if (!t.isObjectProperty(prop) || prop.computed) {
      invalidRoot = true
      continue
    }
    const key = getStaticPropertyKey(prop)
    if (!key) {
      invalidRoot = true
      continue
    }
    keys.push(key)
    if (key === 'inheritAttrs' && t.isBooleanLiteral(prop.value)) {
      inheritAttrs = prop.value.value
    } else if (key === 'name' && t.isStringLiteral(prop.value) && prop.value.value.trim() !== '') {
      name = prop.value.value
    } else if (
      key === 'name' &&
      t.isTemplateLiteral(prop.value) &&
      prop.value.expressions.length === 0 &&
      (prop.value.quasis[0]?.value.cooked ?? '').trim() !== ''
    ) {
      name = prop.value.quasis[0]!.value.cooked!
    } else {
      unsupportedKeys.push(key)
    }
  }

  return {
    invalidRoot,
    keys,
    unsupportedKeys,
    ...(inheritAttrs !== undefined && { inheritAttrs }),
    ...(name !== undefined && { name })
  }
}

/**
 * 提取 defineOptions({ key }) 的顶层键名。
 */
function extractOptionKeys(optionsArg: unknown): string[] {
  if (!optionsArg || typeof optionsArg !== 'object' || Array.isArray(optionsArg)) {
    return []
  }

  return Object.keys(optionsArg)
}
