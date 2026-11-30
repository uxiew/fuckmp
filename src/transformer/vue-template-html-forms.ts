import { getSimpleVueExpression, type VueTemplateElement, type VueTemplateProp } from '@/parser/vue-template-ast.js'
import type { TransformContext } from '@/types/index.js'
import type { TemplateTransformResult } from './template-transformer.js'
import type { UiRootAttributes } from './ui/render.js'
import { extractWxmlTemplateExpression } from './vue-template-node-utils.js'
import { renderWxmlString } from './wxml-literals.js'

function nameOf(prop: VueTemplateProp): string | undefined {
  return prop.type === 6 ? prop.name : getSimpleVueExpression(prop.arg)
}

export function renderHtmlFormModel(
  node: VueTemplateElement, result: TemplateTransformResult, context: TransformContext,
  renderAttrs: (props: VueTemplateProp[], tag: string, write?: UiRootAttributes['modelWrite'], inheritStyle?: boolean) => string
): string | null | undefined {
  const model = node.props.find(prop => prop.type === 7 && prop.name === 'model')
  if (model?.type !== 7 || !model.exp) return undefined
  const typeProp = node.tag === 'input' ? node.props.find(prop => prop.type === 6 && prop.name === 'type') : undefined
  const type = typeProp?.type === 6 ? typeProp.value?.content : undefined
  if (node.tag !== 'select' && type !== 'checkbox' && type !== 'radio') return undefined
  const value = extractWxmlTemplateExpression(model.exp, context)
  if (type === 'checkbox') {
    if (node.props.some(prop => ['value', 'true-value', 'false-value'].includes(nameOf(prop) ?? ''))) return null
    const initial = context.reactiveVariables?.get(value)?.initialValue ?? context.data[value]
    if (Array.isArray(initial)) return null
    return `<switch${renderAttrs(node.props.filter(prop => prop !== typeProp), 'switch')} />`
  }
  if (type === 'radio') {
    const valueProp = node.props.find(prop => prop.type === 6 && prop.name === 'value')
    if (valueProp?.type !== 6 || !valueProp.value) return null
    const literal = renderWxmlString(valueProp.value.content, result, context)
    const isChange = (prop: VueTemplateProp) => prop.type === 7 && prop.name === 'on' && nameOf(prop) === 'change'
    const inputProps = node.props.filter(prop => prop !== model && prop !== valueProp && prop !== typeProp && !isChange(prop))
    const group = renderAttrs(node.props.filter(prop => prop === model || isChange(prop)), 'radio-group', {
      event: 'change', value: { kind: 'constant', value: valueProp.value.content }
    }, false)
    return `<radio-group${group}><radio value="{{${literal}}}" checked="{{${value} === ${literal}}}"${renderAttrs(inputProps, 'radio')} /></radio-group>`
  }
  if (node.props.some(prop => nameOf(prop) === 'multiple')) return null
  const labels: string[] = []
  const values: string[] = []
  for (const option of node.children) {
    if (option.type === 3 || option.type === 2 && !option.content.trim()) continue
    if (option.type !== 1 || option.tag !== 'option' || option.children.some(child => child.type !== 2) ||
      option.props.some(prop => prop.type !== 6 || prop.name !== 'value')) return null
    const label = option.children.map(child => child.type === 2 ? child.content : '').join('')
    const optionValue = option.props.find(prop => prop.type === 6 && prop.name === 'value')
    labels.push(label)
    values.push(optionValue?.type === 6 ? optionValue.value?.content ?? '' : label)
  }
  if (!labels.length) return null
  const labelsInWxml = labels.map(label => renderWxmlString(label, result, context))
  const valuesInWxml = values.map(option => renderWxmlString(option, result, context))
  const select = (items: (string | number)[], fallback: string) => valuesInWxml.reduceRight((tail, option, index) =>
    `${value} === ${option} ? ${items[index]} : ${tail}`, fallback)
  const attrs = renderAttrs(node.props, 'picker', {
    event: 'change', value: { kind: 'indexInto' }, dataAttr: `data-fmp-ui-model-value="{{[${valuesInWxml.join(', ')}]}}"`
  })
  return `<picker range="{{[${labelsInWxml.join(', ')}]}}" value="{{${select(labels.map((_, index) => index), '0')}}}"${attrs}><view>{{${select(labelsInWxml, "''")}}}</view></picker>`
}
