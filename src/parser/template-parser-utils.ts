/**
 * Template parser AST helper functions.
 */

import type { TemplateParseResult } from './template-parser.js'
import { getSimpleVueExpression, type VueTemplateDirective, type VueTemplateElement, type VueTemplateProp } from './vue-template-ast.js'

/**
 * 微信小程序原生组件标签。
 *
 * Vue 编译器会把带连字符的标签标记为组件；但微信原生组件中也存在
 * `scroll-view` / `swiper-item` 等连字符标签。这里显式排除原生标签，
 * 避免生成不存在的 `usingComponents` 引用。
 */
const MINIPROGRAM_NATIVE_COMPONENT_TAGS = new Set([
  'ad',
  'ad-custom',
  'audio',
  'button',
  'camera',
  'canvas',
  'channel-live',
  'channel-video',
  'checkbox',
  'checkbox-group',
  'cover-image',
  'cover-view',
  'custom-wrapper',
  'editor',
  'form',
  'functional-page-navigator',
  'icon',
  'image',
  'input',
  'keyboard-accessory',
  'label',
  'live-player',
  'live-pusher',
  'map',
  'match-media',
  'movable-area',
  'movable-view',
  'navigation-bar',
  'navigator',
  'official-account',
  'open-data',
  'page-container',
  'page-meta',
  'picker',
  'picker-view',
  'picker-view-column',
  'progress',
  'radio',
  'radio-group',
  'rich-text',
  'root-portal',
  'scroll-view',
  'share-element',
  'slider',
  'switch',
  'swiper',
  'swiper-item',
  'textarea',
  'text',
  'video',
  'view',
  'voip-room',
  'web-view'
])

/**
 * 判断模板标签是否为微信小程序原生组件。
 */
export function isMiniprogramNativeComponentTag(tag: string): boolean {
  return MINIPROGRAM_NATIVE_COMPONENT_TAGS.has(tag)
}

/**
 * 判断模板标签是否应视为自定义组件。
 */
export function isTemplateComponentTag(tag: string): boolean {
  if (isMiniprogramNativeComponentTag(tag)) {
    return false
  }

  return /^[A-Z]/.test(tag) || tag.includes('-')
}

/**
 * 获取 Vue template AST 节点位置信息。
 */
export function getTemplateNodeLocation(node: Pick<VueTemplateProp, 'loc'>): string {
  if (node.loc) {
    const { start, end } = node.loc
    return `${start.line}:${start.column}-${end.line}:${end.column}`
  }
  return 'unknown'
}

/**
 * 从 Vue directive AST 属性构造通用指令信息。
 */
export function createTemplateDirectiveInfo(prop: VueTemplateDirective, location: string): {
  name: string
  arg?: string | undefined
  modifiers: VueTemplateDirective['modifiers']
  expression?: string | undefined
  location: string
} {
  return {
    name: prop.name,
    arg: getSimpleVueExpression(prop.arg),
    modifiers: prop.modifiers || [],
    expression: getSimpleVueExpression(prop.exp),
    location
  }
}

/**
 * 从 v-on 指令构造事件信息。
 */
export function createTemplateEventInfo(prop: VueTemplateDirective, location: string): {
  name: string
  handler: string
  modifiers: VueTemplateDirective['modifiers']
  location: string
} {
  return {
    name: getSimpleVueExpression(prop.arg) || 'unknown',
    handler: getSimpleVueExpression(prop.exp) || '',
    modifiers: prop.modifiers || [],
    location
  }
}

/**
 * 从 v-model 指令构造 model 信息。
 */
export function createTemplateModelInfo(prop: VueTemplateDirective, location: string): {
  property: string
  event: string
  modifiers: VueTemplateDirective['modifiers']
  location: string
} {
  return {
    property: getSimpleVueExpression(prop.exp) || 'modelValue',
    event: getSimpleVueExpression(prop.arg) || 'update:modelValue',
    modifiers: prop.modifiers || [],
    location
  }
}

/**
 * 获取 slot 标签名称。
 */
export function getTemplateSlotName(node: VueTemplateElement): string {
  const nameProp = node.props?.find(prop =>
    prop.type === 6 && prop.name === 'name'
  )
  return (nameProp?.type === 6 && nameProp.value?.content) || 'default'
}

/**
 * 获取 slot 标签透传 props。
 */
export function getTemplateSlotProps(node: VueTemplateElement): Record<string, string | undefined> {
  const props: Record<string, string | undefined> = {}

  if (node.props) {
    node.props.forEach(prop => {
      if (prop.type === 6 && prop.name !== 'name') {
        props[prop.name] = prop.value?.content
      } else if (prop.type === 7) {
        props[prop.name] = getSimpleVueExpression(prop.exp)
      }
    })
  }

  return props
}

/**
 * 获取去重后的指令名，保留首次出现顺序。
 */
export function getUniqueTemplateDirectiveNames(directives: Array<{ name: string }>): string[] {
  return Array.from(new Set(directives.map(d => d.name)))
}

/**
 * 获取去重后的事件名，保留首次出现顺序。
 */
export function getUniqueTemplateEventNames(events: Array<{ name: string }>): string[] {
  return Array.from(new Set(events.map(e => e.name)))
}

/**
 * 按旧权重计算模板复杂度评分。
 */
export function getTemplateComplexityScore(result: Pick<TemplateParseResult, 'directives' | 'components' | 'events' | 'models' | 'slots'>): number {
  let score = 0

  score += result.directives.length * 2
  score += result.components.size * 3
  score += result.events.length * 1
  score += result.models.length * 2
  score += result.slots.length * 2

  return score
}
