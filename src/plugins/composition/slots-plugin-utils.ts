/**
 * slots plugin 辅助函数。
 */

import { isAstNode, type ASTNode } from '../../types/ast-base.js'

type SlotConfig = {
  name?: string
  type?: string
  props?: Record<string, unknown>
  content?: unknown
  fallback?: unknown
  target?: string
}

/** 检查是否有插槽指令。 */
export function hasSlotDirective(node: ASTNode): boolean {
  if (!node.directives) return false

  return node.directives.some((directive) =>
    directive.name === 'slot' || directive.name.startsWith('slot:')
  )
}

/** 提取插槽名称。 */
export function extractSlotName(node: ASTNode): string | null {
  if (node.attributes) {
    for (const attr of node.attributes) {
      if (attr.name === 'name') {
        return attr.value
      }
    }
  }

  if (node.type === 'VueSlot') {
    return node.name ?? null
  }

  return null
}

/** 提取插槽属性。 */
export function extractSlotProps(node: ASTNode): Record<string, unknown> {
  const props: Record<string, unknown> = {}

  if (node.attributes) {
    for (const attr of node.attributes) {
      if (attr.name !== 'name' && !attr.name.startsWith('v-')) {
        props[attr.name] = attr.value
      }
    }
  }

  if (node.type === 'VueSlot' && node.props) {
    Object.assign(props, node.props)
  }

  return props
}

/** 提取回退内容。 */
export function extractFallbackContent(node: ASTNode): unknown {
  if (node.children && node.children.length > 0) {
    return generateChildrenTemplate(node.children)
  }

  if (node.type === 'VueSlot' && node.fallback) {
    return node.fallback
  }

  return null
}

/** 提取插槽目标。 */
export function extractSlotTarget(node: ASTNode): string | null {
  if (node.directives) {
    for (const directive of node.directives) {
      if (directive.name === 'slot') {
        return directive.argument || 'default'
      }
    }
  }

  if (node.attributes) {
    for (const attr of node.attributes) {
      if (attr.name.startsWith('#')) {
        return attr.name.substring(1)
      }
    }
  }

  return null
}

/** 提取插槽内容。 */
export function extractSlotContent(node: ASTNode): unknown {
  if (node.children && node.children.length > 0) {
    return generateChildrenTemplate(node.children)
  }

  return null
}

/** 生成插槽代码。 */
export function generateSlotCode(slotName: string, props: Record<string, unknown>): string {
  const parts: string[] = []

  parts.push(`<slot name="${slotName}"`)

  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'string') {
      parts.push(`${key}="${value}"`)
    } else {
      parts.push(`${key}="{{${JSON.stringify(value)}}}"`)
    }
  }

  parts.push('></slot>')

  return parts.join(' ')
}

/** 生成插槽使用代码。 */
export function generateSlotUsageCode(
  slotTarget: string,
  props: Record<string, unknown>,
  content: unknown
): string {
  const parts: string[] = []

  if (slotTarget === 'default') {
    parts.push(generateContentTemplate(content))
  } else {
    parts.push(`<view slot="${slotTarget}"`)

    for (const [key, value] of Object.entries(props)) {
      if (typeof value === 'string') {
        parts.push(`${key}="${value}"`)
      } else {
        parts.push(`${key}="{{${JSON.stringify(value)}}}"`)
      }
    }

    parts.push('>')
    parts.push(generateContentTemplate(content))
    parts.push('</view>')
  }

  return parts.join('')
}

/** 生成子元素模板。 */
export function generateChildrenTemplate(children: unknown[]): string {
  return children.map(child => generateContentTemplate(child)).join('')
}

/** 生成内容模板。 */
export function generateContentTemplate(content: unknown): string {
  if (typeof content === 'string') {
    return content
  }

  if (isAstNode(content)) {
    if (content.type === 'text') {
      return typeof content.value === 'string' ? content.value : ''
    }

    if (content.type === 'element') {
      return typeof content.outerHTML === 'string' && content.outerHTML ? content.outerHTML : String(content)
    }
  }

  return ''
}

/** 生成作用域插槽。 */
export function generateScopedSlot(
  slotName: string,
  slotProps: Record<string, unknown>,
  content: unknown
): string {
  const scopeData = Object.entries(slotProps)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join(', ')

  return `
      <template name="${slotName}_scoped">
        <view data-scope="{${scopeData}}">
          ${generateContentTemplate(content)}
        </view>
      </template>
    `
}

/** 生成插槽的运行时配置。 */
export function generateSlotsRuntimeConfig(slots: Record<string, SlotConfig>) {
  return {
    type: 'slots',
    slots: Object.entries(slots).map(([name, config]) => ({
      name,
      type: config.type,
      props: config.props,
      content: config.content || config.fallback,
      target: config.target
    }))
  }
}

/** 验证插槽配置。 */
export function validateSlotConfig(config: SlotConfig): boolean {
  if (!config.name || typeof config.name !== 'string') {
    return false
  }

  if (!['definition', 'usage'].includes(config.type ?? '')) {
    return false
  }

  return true
}

/** 优化插槽渲染。 */
export function optimizeSlotRendering(slots: Record<string, SlotConfig>): Record<string, SlotConfig> {
  const optimized: Record<string, SlotConfig> = {}

  for (const [name, config] of Object.entries(slots)) {
    if (!config.content && !config.fallback) {
      continue
    }

    if (optimized[name]) {
      optimized[name] = mergeSlotConfigs(optimized[name], config)
    } else {
      optimized[name] = config
    }
  }

  return optimized
}

/** 合并插槽配置。 */
export function mergeSlotConfigs(config1: SlotConfig, config2: SlotConfig): SlotConfig {
  return {
    ...config1,
    ...config2,
    props: { ...config1.props, ...config2.props }
  }
}
