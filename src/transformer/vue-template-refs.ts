import { isMiniprogramNativeComponentTag } from '@/parser/template-parser-utils.js'
import type { VueTemplateElement, VueTemplateProp } from '@/parser/vue-template-ast.js'
import type { TransformContext } from '@/types/index.js'
import type { TemplateTransformResult } from './template-transformer.js'
import { transformVueTemplateTagName } from './vue-template-node-utils.js'
import { resolveStaticDirectiveArgument, toKebabCase } from './vue-template-node-basic-utils.js'

export const nativeComponentPlaceholders = new WeakMap<TransformContext, Record<string, { tag: string; route: string }>>()

export function isTemplateRefProp(prop: VueTemplateProp): boolean {
  return prop.type === 6 ? prop.name === 'ref' : prop.name === 'bind' && resolveStaticDirectiveArgument(prop.arg) === 'ref'
}

export function stripVirtualTemplateRefs(
  node: VueTemplateElement, result: TemplateTransformResult, isRef: (prop: VueTemplateProp) => boolean
): VueTemplateElement {
  if (!node.props.some(isRef)) return node
  return { ...node, props: node.props.filter(prop => {
    if (!isRef(prop)) return true
    warnTemplateRef(result, prop, '此标签没有可引用的原生节点；请将 ref 放在原生节点或独立小程序组件上')
    return false
  }) }
}

export function registerNativeTemplateRef(
  prop: VueTemplateProp, result: TemplateTransformResult, context: TransformContext,
  tagName: string | undefined, insideLoop: boolean, attrs: string[]
): string | undefined {
  const name = prop.type === 6 ? prop.value?.content : undefined
  if (!name || insideLoop || !tagName) {
    warnTemplateRef(result, prop, insideLoop ? 'v-for 内的 ref 不支持数组引用；请使用静态 ref 或原生选择器' :
      '仅支持静态 ref="名称"；动态或函数 ref 请改用原生选择器')
    return
  }
  const names = [...context.nativeTemplateRefBindings ?? []].flatMap(([binding, { key }]) => key === name ? [binding] : [])
  const plain = context.reactiveVariables?.get(name)
  if (plain?.type === 'ref' && plain.initialValue == null && !context.nativeTemplateRefBindings?.has(name) &&
    context.setupInitializers?.get(name)?.kind !== 'deferred') names.push(name)
  if (!names.length) {
    warnTemplateRef(result, prop, `未找到 ${name} 对应的 ref()、ref(null) 或 useTemplateRef('名称')；请声明对应的 setup 引用`)
    return
  }
  const refs = result.nativeTemplateRefs ??= []
  const marker = `fmp-template-ref-${refs.length + 1}`
  const component = !isMiniprogramNativeComponentTag(transformVueTemplateTagName(tagName))
  const placeholder = component && nativeComponentPlaceholders.get(context)?.[toKebabCase(tagName)]
  refs.push({ names, selector: '.' + marker, component, ...(placeholder && {
    deferred: true, ...(placeholder.tag !== 'view' && { loading: true })
  }) })
  if (placeholder) attrs.push(`data-fmp-ref-route="${placeholder.route.replace(/"/g, '&quot;')}"`,
    `data-fmp-ref-marker="${marker}"`, 'bind:fmprefready="_fmpDeferredRefReady"')
  return marker
}

export function addTemplateRefClass(attrs: string[], refClass: string): void {
  const marker = refClass.trim()
  if (!marker) return
  const index = attrs.findIndex(attr => attr.startsWith('class="'))
  if (index < 0) attrs.push(`class="${marker}"`)
  else attrs[index] = `class="${marker} ${attrs[index]!.slice(7)}`
}

function warnTemplateRef(result: TemplateTransformResult, prop: VueTemplateProp, message: string): void {
  ;(result.eventWarnings ??= []).push({ message: `模板 ref 降级: ${message}`, line: prop.loc.start.line })
}
