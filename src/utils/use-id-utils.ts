/**
 * useId 原生目标映射工具。
 */

export interface UseIdEntry {
  variable: string
  baseId: string
}

export type UseIdNativeRecord = {
  supported: true
  strategy: 'native-stable-id'
  target: 'miniprogram-native'
  ids: UseIdEntry[]
}

/**
 * 创建 useId 原生映射记录。
 */
export function createUseIdNativeRecord(
  filename: string,
  variableName: string,
  previousIds: UseIdEntry[] = []
): UseIdNativeRecord {
  const entry = {
    variable: variableName,
    baseId: createStableUseIdBase(filename, variableName)
  }

  const ids = [...previousIds.filter(item => item.variable !== variableName), entry]

  return {
    supported: true,
    strategy: 'native-stable-id',
    target: 'miniprogram-native',
    ids
  }
}

/**
 * 生成 useId 在原生目标下的映射注释。
 */
export function generateUseIdNativeComment(useIds: Record<string, unknown>, targetLabel: string): string {
  if (!useIds?.supported) {
    return ''
  }

  const variables = getUseIdEntries(useIds).map(entry => entry.variable).join(', ') || 'none'

  const instanceNote = targetLabel === '组件'
    ? '，并在组件实例 attached 时补充实例级唯一后缀'
    : ''

  return `// useId 原生映射：微信原生${targetLabel}目标使用稳定 data id${instanceNote}。
// useId variables: ${variables}

`
}

/**
 * 生成组件实例级 useId 计数器。
 */
export function generateUseIdCounterDeclaration(useIds: Record<string, unknown>): string {
  if (!useIds?.supported || getUseIdEntries(useIds).length === 0) {
    return ''
  }

  return 'let __vue3wxUseIdCounter = 0\n\n'
}

/**
 * 生成组件 attached 阶段的 useId 初始化代码。
 */
export function generateUseIdComponentInitCode(entry: UseIdEntry): string {
  return `this.setData({
        ${entry.variable}: \`${entry.baseId}-\${++__vue3wxUseIdCounter}\`
      })`
}

/**
 * 获取 useId 记录条目。
 */
export function getUseIdEntries(useIds: Record<string, unknown>): UseIdEntry[] {
  return Array.isArray(useIds?.ids) ? useIds.ids : []
}

/**
 * 剥离本机或临时目录绝对前缀，保证不同构建根目录生成一致的 useId 哈希。
 */
function normalizePortableIdSource(filename: string): string {
  const slashPath = filename.replace(/\\/g, '/')
  const nmIdx = slashPath.lastIndexOf('/node_modules/')
  if (nmIdx !== -1) return slashPath.slice(nmIdx + '/node_modules/'.length)
  const srcIdx = slashPath.lastIndexOf('/src/')
  if (srcIdx !== -1) return slashPath.slice(srcIdx + 1)
  return slashPath
}

/**
 * 创建稳定的原生 id 前缀。
 */
function createStableUseIdBase(filename: string, variableName: string): string {
  const hash = hashString(`${normalizePortableIdSource(filename)}:${variableName}`)
  const safeName = variableName.replace(/[^a-zA-Z0-9_-]/g, '-')

  return `vue3wx-${hash}-${safeName}`
}

/**
 * 小型稳定 hash，避免引入 Node crypto 依赖。
 */
function hashString(input: string): string {
  let hash = 5381

  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) + hash) ^ input.charCodeAt(i)
  }

  return (hash >>> 0).toString(36)
}
