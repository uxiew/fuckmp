import { parseExpression } from '@babel/parser'
import { resolve } from 'node:path'
import type { VueTemplateElement, VueTemplateNode, VueTemplateProp } from '@/parser/vue-template-ast.js'
import type { TransformContext } from '@/types/index.js'
import type { NativeModelHandler, TemplateTransformResult } from '../template-transformer.js'
import { extractVueTemplateExpression, extractWxmlTemplateExpression, isVueTemplateSelfClosingTag, transformVueTemplateTagName } from '../vue-template-node-utils.js'
import type { InlineUiComponent, UiMapping, UiNode, UiProp, UiSpacingPair, UiValue } from './contract.js'
import { resolveUiTag } from './registry.js'
import { selectionChecked, type UiSelection } from './group-selection.js'
import { camelizeUiName } from './events.js'
import { reuseRenderedSlots } from './slot-templates.js'
import { needsWxmlStringBinding, renderLiteralWxmlText, renderWxmlString } from '../wxml-literals.js'

type Value = { literal: UiValue | UiSpacingPair } | { expression: string }
type Position = Pick<VueTemplateProp, 'loc'> | VueTemplateElement
type RenderChild = (node: VueTemplateNode, selection: UiSelection | null, itemClass?: string) => string
export interface UiRootAttributes {
  className: string
  dynamicClass: string
  style: string
  modelWrite?: { event: string; attribute?: string; value: NonNullable<NativeModelHandler['uiValue']>; dataAttr?: string }
}

function warnUi(result: TemplateTransformResult, node: Position, message: string): void {
  ;(result.uiWarnings ??= []).push({ message: `UI 组件降级: ${message}`, line: node.loc.start.line })
}

export function renderUiElement(
  node: VueTemplateElement,
  context: TransformContext,
  result: TemplateTransformResult,
  renderChild: RenderChild,
  renderRootAttrs: (props: VueTemplateProp[], tag: string, attrs: UiRootAttributes, events?: Readonly<Record<string, string>>) => string,
  renderNative: (tag: string, events?: Readonly<Record<string, string>>) => string,
  selection: UiSelection | null
): string | undefined {
  const ui = resolveUiTag(node.tag, context)
  if (ui === undefined) return
  if (ui === null) {
    warnUi(result, node, `<${node.tag}> 不是已注册的 fuckmp/ui 组件`)
    return ''
  }
  if (ui.kind === 'inline') {
    if (ui.wxss) (result.uiStyles ??= new Set()).add(ui.wxss)
    return renderInlineUi(ui, node, context, result, renderChild, renderRootAttrs, selection)
  }
  if (!context.uiInputRoot || [...context.components.keys()].some(name => transformVueTemplateTagName(name) === ui.tag)) {
    warnUi(result, node, `无法注册 <${node.tag}>：缺少输入目录或原生标签 ${ui.tag} 已被使用`)
    return ''
  }
  ;(result.uiNativeComponents ??= new Map()).set(ui.tag, resolve(context.uiInputRoot, ui.source))
  if (ui.wxss) (result.uiStyles ??= new Set()).add(ui.wxss)
  if (!ui.root && !ui.props && !ui.slots) return renderNative(ui.tag, ui.events)
  return renderInlineUi({
    ...ui,
    kind: 'inline',
    root: { ...ui.root, tag: ui.tag, children: (ui.slots ?? ['default']).map(slot => ({ slot })) }
  }, node, context, result, renderChild, renderRootAttrs, null, true)
}

function renderInlineUi(
  definition: InlineUiComponent,
  element: VueTemplateElement,
  context: TransformContext,
  result: TemplateTransformResult,
  renderChild: RenderChild,
  renderAttrs: Parameters<typeof renderUiElement>[4],
  selection: UiSelection | null,
  nativeSlots = false
): string {
  const rules = definition.props ?? {}
  const bindings = new Map<string, Value>()
  const rest: VueTemplateProp[] = []
  const routedNames = new Set(childEventNames(definition.root))
  const routedEvents = new Map<string, VueTemplateProp>()
  const model = (definition.events?.['update:modelValue'] || definition.modelWrite) &&
    element.props.find(prop => prop.type === 7 && prop.name === 'model' && !prop.arg)
  for (const prop of element.props) {
    if (prop.type === 7 && prop.name === 'on' && prop.arg?.type === 4 &&
        prop.arg.isStatic && (routedNames.has(prop.arg.content) || routedNames.has(camelizeUiName(prop.arg.content)))) {
      routedEvents.set(routedNames.has(prop.arg.content) ? prop.arg.content : camelizeUiName(prop.arg.content), prop)
      continue
    }
    const key = prop.type === 6 ? prop.name : prop.name === 'bind' && prop.arg?.type === 4 && prop.arg.isStatic
      ? prop.arg.content : undefined
    if (prop.type === 7 && prop.name === 'bind' && !key) {
      warnUi(result, prop, `<${element.tag}> 不支持动态属性名或对象展开`)
      continue
    }
    const name = key && camelizeUiName(key)
    const rule = name && Object.hasOwn(rules, name) ? rules[name] : undefined
    if (!name || !rule) {
      rest.push(prop)
      continue
    }
    if (name === 'modelValue' && model) continue
    const value = readProp(prop, rule, context)
    if (value) bindings.set(name, value)
    else warnUi(result, prop, `<${element.tag}> 的 ${key} 不支持该属性值`)
  }
  for (const [name, rule] of Object.entries(rules)) {
    if (!bindings.has(name) && rule.default !== undefined) bindings.set(name, { literal: rule.default })
  }
  const group = definition.selection
  const item = definition.selectionItem
  const literal = (value: string) => renderWxmlString(value, result, context)
  const expressionForValue = (value: Value) => valueExpression(value, literal)
  const bound = group && bindings.get(group.modelProp)
  const groupValue = !group ? undefined : group.modelProp === 'modelValue' && model && model.type === 7
    ? extractWxmlTemplateExpression(model.exp, context)
    : bound && expressionForValue(bound)
  const alias = `__fmpUiSelected${element.loc.start.offset}`
  const childSelection: UiSelection | null = group
    ? (groupValue && groupValue !== 'null' ? { ...group, expression: alias + '.value' } : null)
    : selection
  if (selection && item?.channel === selection.channel) {
    const value = bindings.get(item.valueProp)
    const expression = value ? expressionForValue(value) : "''"
    bindings.set(item.stateProp, { expression: selectionChecked(selection, expression, result, context) })
  }
  const slots = new Map<string, VueTemplateNode[]>()
  const accepted = new Set(slotNames(definition.root))
  for (const child of element.children) {
    const directive = child.type === 1 && child.tag === 'template'
      ? child.props.find(prop => prop.type === 7 && prop.name === 'slot') : undefined
    if (directive?.type === 7 && child.type === 1) {
      const name = directive.arg?.type === 4 && directive.arg.isStatic ? directive.arg.content : undefined
      if (!name || directive.exp || !accepted.has(name) || child.props.length !== 1) {
        warnUi(result, directive, `<${element.tag}> 只支持已声明的静态具名插槽，不支持插槽参数或指令`)
        continue
      }
      addSlot(name, child.children)
    } else if (accepted.has('default')) {
      addSlot('default', [child])
    }
  }
  for (const prop of rest) {
    if (prop.type === 7 && prop.name === 'slot') warnUi(result, prop, `<${element.tag}> 请使用 <template #name> 投递插槽`)
  }
  const renderedSlots = new Map<string, { content: string; marker: string }>()
  return reuseRenderedSlots(render(definition.root, true), renderedSlots.values(), result, context)

  function addSlot(name: string, children: VueTemplateNode[]) {
    const existing = slots.get(name)
    if (existing) existing.push(...children)
    else slots.set(name, [...children])
  }

  function render(node: UiNode, root = false): string {
    if (node.whenSlot && Boolean(slots.get(node.whenSlot.name)?.length) === Boolean(node.whenSlot.not)) return ''
    let attrs = ''
    if (node.when) {
      const value = bindings.get(node.when.prop)
      if (value && 'expression' in value) {
        attrs += attribute('wx:if', mustache(node.when.not ? `!(${value.expression})` : value.expression))
      } else if (Boolean(value?.literal) === Boolean(node.when.not)) {
        return ''
      }
    }
    const classes = node.className ? [node.className] : []
    const dynamicClasses: string[] = []
    const styles: string[] = []
    for (const [name, value] of Object.entries(node.attrs ?? {})) attrs += attribute(name, escapeAttr(value))
    for (const map of node.map ?? []) {
      const prop = map.to === 'style' && map.fallbackProp && !bindings.has(map.prop) ? map.fallbackProp : map.prop
      const value = bindings.get(prop)
      if (!value) continue
      if (map.to === 'attr') {
        attrs += attribute(map.name, renderAttributeValue(value, expressionForValue))
      } else if (map.to === 'class') {
        if ('literal' in value) {
          const key = String(value.literal)
          if (Object.hasOwn(map.values, key)) classes.push(map.values[key]!)
        } else {
          const expression = Object.entries(map.values).reduceRight((fallback, [key, className]) => {
            const literal = rules[map.prop]?.type === 'string' ? quote(key) : key
            return `(${value.expression} === ${literal} ? ${quote(className)} : ${fallback})`
          }, "''")
          dynamicClasses.push(expression)
        }
      } else {
        const css = renderStyle(map, value, rules[prop])
        if (css !== undefined) styles.push(`${map.name}:${css};`)
      }
    }
    const presentation = { className: classes.join(' '), dynamicClass: dynamicClasses.join(" + ' ' + "), style: styles.join('') }
    if (root) {
      const modelWrite = definition.modelWrite && resolveModelWrite(definition.modelWrite, bindings, expressionForValue)
      attrs += renderAttrs(rest, node.tag, modelWrite ? { ...presentation, modelWrite } : presentation, definition.events)
    } else {
      const dynamicClass = presentation.dynamicClass && mustache(presentation.dynamicClass)
      if (presentation.className || dynamicClass) attrs += attribute('class', [presentation.className, dynamicClass].filter(Boolean).join(' '))
      if (presentation.style) attrs += attribute('style', presentation.style)
      if (node.events) {
        const props = Object.keys(node.events).flatMap(name => routedEvents.get(name) ?? [])
        attrs += renderAttrs(props, node.tag, { className: '', dynamicClass: '', style: '' }, node.events)
      }
    }
    const value = node.text ? bindings.get(node.text) : undefined
    const text = !value ? '' : 'expression' in value ? mustache(value.expression)
      : renderLiteralWxmlText(String(value.literal), result, context)
    const children = text + (node.children ?? []).map(child => {
      if (!('slot' in child)) return render(child)
      let slot = renderedSlots.get(child.slot)
      if (!slot) {
        slot = {
          content: (slots.get(child.slot) ?? []).map(value => renderChild(value, childSelection, child.itemClass)).join(''),
          marker: `<!--fmpUiSlot${element.loc.start.offset}_${renderedSlots.size}-->`
        }
        renderedSlots.set(child.slot, slot)
      }
      return nativeSlots && child.slot !== 'default' && slot.content
        ? `<view slot="${child.slot}">${slot.marker}</view>`
        : slot.content ? slot.marker : ''
    }).join('')
    const content = root && group && groupValue && [...renderedSlots.values()].some(slot => slot.content.includes(alias))
      ? `<block wx:for="${mustache(`[{key: 0, value: ${groupValue}}]`)}" wx:for-item="${alias}" wx:for-index="${alias}Index" wx:key="key">${children}</block>`
      : children
    return isVueTemplateSelfClosingTag(node.tag, content)
      ? `<${node.tag}${attrs} />` : `<${node.tag}${attrs}>${content}</${node.tag}>`
  }
}

function resolveModelWrite(
  { event, attribute: attr, source }: NonNullable<InlineUiComponent['modelWrite']>,
  bindings: ReadonlyMap<string, Value>,
  expressionForValue: (value: Value) => string
): UiRootAttributes['modelWrite'] {
  const base = attr ? { event, attribute: attr } : { event }
  if ('constant' in source) return { ...base, value: { kind: 'constant', value: source.constant } }
  const bound = bindings.get('prop' in source ? source.prop : source.indexInto)
  const dataAttr = bound && attribute('data-fmp-ui-model-value', mustache(expressionForValue(bound))).trimStart()
  return { ...base, value: { kind: 'prop' in source ? 'prop' : 'indexInto' }, ...(dataAttr && { dataAttr }) }
}

function childEventNames(node: UiNode): string[] {
  return (node.children ?? []).flatMap(child => 'slot' in child
    ? [] : [...Object.keys(child.events ?? {}), ...childEventNames(child)])
}

function slotNames(node: UiNode): string[] {
  return (node.children ?? []).flatMap(child => 'slot' in child ? [child.slot] : slotNames(child))
}

function readProp(prop: VueTemplateProp, rule: UiProp, context: TransformContext): Value | undefined {
  if (prop.type === 6) {
    const content = prop.value?.content ?? ''
    if (rule.type === 'boolean') {
      if (content !== '' && content !== 'true' && content !== 'false') return
      return validateLiteral(content !== 'false', rule)
    }
    if (rule.type === 'number' || rule.type === 'length' || rule.type === 'spacing') {
      const number = content.trim() ? Number(content) : NaN
      if (rule.type === 'number' || !Number.isNaN(number)) return validateLiteral(number, rule)
    }
    return validateLiteral(content, rule)
  }
  const value = extractVueTemplateExpression(prop.exp?.loc.source ?? prop.exp, context).trim()
  try {
    const node = parseExpression(value)
    if (rule.type === 'string-array' && node.type === 'ArrayExpression') {
      const strings = node.elements.flatMap(el => el?.type === 'StringLiteral' ? [el.value] : [])
      return strings.length === node.elements.length ? { literal: strings } : undefined
    }
    if (node.type === 'NumericLiteral' || node.type === 'StringLiteral' || node.type === 'BooleanLiteral') {
      return validateLiteral(node.value, rule)
    }
    if (node.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'NumericLiteral') {
      return validateLiteral(-node.argument.value, rule)
    }
    if (rule.type === 'spacing' && node.type === 'ArrayExpression' && node.elements.length === 2) {
      const [horizontal, vertical] = node.elements
      if (horizontal?.type === 'NumericLiteral' && vertical?.type === 'NumericLiteral' &&
          isNonnegative(horizontal.value) && isNonnegative(vertical.value)) {
        return { literal: [horizontal.value, vertical.value] }
      }
      return
    }
    if (node.type !== 'Identifier' && node.type !== 'MemberExpression') return
  } catch {
    return
  }
  if (!(rule.type === 'boolean' && rule.unsupported) &&
    /^[a-zA-Z_$][\w$]*(?:(?:\.[a-zA-Z_$][\w$]*)|(?:\[(?:\d+|[a-zA-Z_$][\w$]*)\]))*$/.test(value)) {
    return { expression: value }
  }
  return undefined
}

function validateLiteral(value: UiValue, rule: UiProp): Value | undefined {
  if (rule.type === 'length') {
    if (typeof value === 'number' ? isNonnegative(value) :
      typeof value === 'string' && /^(?:auto|(?:\d+(?:\.\d+)?|\.\d+)(?:rpx|px|%|vh|vw|rem|em))$/.test(value)) {
      return { literal: value }
    }
    return
  }
  if (rule.type === 'spacing') {
    if (typeof value === 'number' ? isNonnegative(value) :
      typeof value === 'string' && Object.hasOwn(rule.presets, value)) return { literal: value }
    return
  }
  if (typeof value !== rule.type) return
  if (rule.type === 'boolean' && rule.unsupported && value !== false) return
  if (rule.type === 'string' && rule.values && !rule.values.includes(String(value))) return
  if (rule.type === 'number' && typeof value === 'number' &&
      (!Number.isFinite(value) || (rule.integer && !Number.isInteger(value)) ||
        value < (rule.min ?? -Infinity) || value > (rule.max ?? Infinity))) return
  return { literal: value }
}

function isNonnegative(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

function renderAttributeValue(value: Value, expressionForValue: (value: Value) => string): string {
  if ('expression' in value) return mustache(value.expression)
  if (typeof value.literal === 'boolean' || Array.isArray(value.literal) ||
    typeof value.literal === 'string' && needsWxmlStringBinding(value.literal)) return mustache(expressionForValue(value))
  return escapeAttr(String(value.literal))
}

function renderStyle(map: Extract<UiMapping, { to: 'style' }>, value: Value, rule?: UiProp): string | undefined {
  const multiply = map.multiply ?? 1
  const divide = map.divide ?? 1
  const unit = map.unit ?? ''
  if (rule?.type === 'length') {
    if ('literal' in value) {
      if (typeof value.literal === 'string') return escapeAttr(value.literal)
    } else {
      const expression = value.expression
      return mustache(`${expression} === ${expression} * 1 ? (${expression} + ${quote(unit)}) : ${expression}`)
    }
  }
  if (rule?.type === 'spacing') {
    const axis = map.axis ?? 0
    if ('literal' in value) {
      const size = value.literal
      const numeric = typeof size === 'number' ? size : typeof size === 'string' ? rule.presets[size]?.[axis] :
        typeof size === 'object' ? size[axis] : undefined
      return typeof numeric !== 'number' ? undefined : `${numeric * multiply / divide}${unit}`
    }
    const source = value.expression
    const numeric = Object.entries(rule.presets).reduceRight((fallback, [name, spacing]) =>
      `(${source} === ${quote(name)} ? ${spacing[axis]} : ${fallback})`,
    `(${source} === ${source} * 1 ? ${source} : ${source}[${axis}])`)
    return mustache(`(${numeric} * ${multiply} / ${divide})`) + unit
  }
  if ('literal' in value) {
    if (typeof value.literal === 'number') return `${value.literal * multiply / divide}${unit}`
    if (typeof value.literal === 'string' && !/[;{}]/.test(value.literal)) return escapeAttr(value.literal)
    return undefined
  }
  const expression = multiply === 1 && divide === 1 ? value.expression : `(${value.expression} * ${multiply} / ${divide})`
  return mustache(expression) + unit
}

function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n')}'`
}

function valueExpression(value: Value, renderString: (text: string) => string): string {
  if ('expression' in value) return value.expression
  const literal = value.literal
  if (typeof literal === 'string') return renderString(literal)
  if (typeof literal === 'object') return `[${literal.map(item => typeof item === 'string' ? renderString(item) : item).join(',')}]`
  return String(literal)
}

function mustache(expression: string): string {
  return `{{${escapeAttr(expression)}}}`
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
}

function attribute(name: string, value: string): string {
  return ` ${name}="${value}"`
}
