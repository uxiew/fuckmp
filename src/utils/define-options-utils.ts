/**
 * defineOptions 原生目标降级工具。
 */

export type DefineOptionsDegradeRecord = {
  unsupported: boolean
  strategy: 'degraded'
  target: 'miniprogram-native'
  keys: string[]
  reason: string
  inheritAttrs?: boolean
}

const DEFINE_OPTIONS_DEGRADE_REASON =
  'defineOptions declares Vue component options; native WeChat Mini Program Page/Component output has no reliable Vue option merging equivalent.'

/**
 * 创建 defineOptions 降级记录。
 */
export function createDefineOptionsDegradeRecord(optionsArg: unknown, previousKeys: string[] = []): DefineOptionsDegradeRecord {
  const keys = Array.from(new Set([...previousKeys, ...extractOptionKeys(optionsArg)]))
  const inheritAttrs = optionsArg && typeof optionsArg === 'object' && 'inheritAttrs' in optionsArg
    ? optionsArg.inheritAttrs : undefined

  return {
    unsupported: !keys.length || keys.some(key => key !== 'inheritAttrs') || typeof inheritAttrs !== 'boolean',
    strategy: 'degraded',
    target: 'miniprogram-native',
    keys,
    reason: DEFINE_OPTIONS_DEGRADE_REASON,
    ...(typeof inheritAttrs === 'boolean' && { inheritAttrs })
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

/**
 * 提取 defineOptions({ key }) 的顶层键名，仅用于降级记录。
 */
function extractOptionKeys(optionsArg: unknown): string[] {
  if (!optionsArg || typeof optionsArg !== 'object' || Array.isArray(optionsArg)) {
    return []
  }

  return Object.keys(optionsArg)
}
