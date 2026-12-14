import { parseExpression } from '@babel/parser'
import { basename, resolve } from 'node:path'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import { unwrapSetupLiteral, readStaticScriptValue } from '@/parser/script-static-value.js'
import type { VueTemplateNode } from '@/parser/vue-template-ast.js'
import { getInlineSfc } from '@/transformer/sfc-inline.js'
import { isGenericNativeSfc, nativeSfcSource, registerNativeSfc } from '@/transformer/sfc-native-events.js'
import { isCustomComponentTag, toKebabCase } from '@/transformer/vue-template-node-basic-utils.js'
import { resolveUiTag } from '@/transformer/ui/registry.js'
import type { ParseResult, TransformContext } from '@/types/index.js'
import { applySourceEdits, type SourceEdit } from './compiler-source-edits.js'

export function prepareNativeTemplate(parsed: ParseResult, context: TransformContext, outputSource: string,
  configured?: ReadonlySet<string>, global?: ReadonlySet<string>, edits: SourceEdit[] = []): string {
  const template = parsed.descriptor.template
  if (!template?.ast) return parsed.template?.content ?? ''
  const self = toKebabCase(basename(parsed.filename, '.vue'))
  const explicit = configured?.has(self) || global?.has(self) ||
    [...context.components.keys()].some(tag => toKebabCase(tag) === self)
  let objectIndex = 0
  const source = template.content + (parsed.script?.content ?? '')
  visit(template.ast)
  return applySourceEdits(template.content, edits)

  function visit(node: VueTemplateNode, guarded = false): void {
    if (node.type === 1) {
      const reservedMarker = (name: string) => /^(?:data-fmp-self|mark:fmpself)$/i.test(name)
      const reserved = node.props.find(prop => prop.type === 6 && reservedMarker(prop.name) ||
        prop.type === 7 && prop.name === 'bind' && prop.arg?.type === 4 && prop.arg.isStatic &&
        reservedMarker(prop.arg.content))
      if (reserved) throw new NativeFunctionCodegenError(reserved.loc.start.line,
        'data-fmp-self 和 mark:fmpSelf 是 .self 的保留属性，请改用其他名称', parsed.filename)
      const tag = node.tag.toLowerCase()
      if (node.tagType === 1 || isCustomComponentTag(node.tag)) {
        const self = node.props.find(prop => prop.type === 7 && prop.name === 'on' &&
          prop.modifiers.some(modifier => modifier.content === 'self'))
        if (self) throw new NativeFunctionCodegenError(self.loc.start.line,
          `<${node.tag}> 的组件事件没有可比较的原生目标；请把 .self 监听器移到组件内的原生元素`, parsed.filename)
      }
      if (tag === 'navigator' || tag === 'a') {
        const prevent = node.props.find(prop => prop.type === 7 && prop.name === 'on' &&
          prop.modifiers.some(modifier => modifier.content === 'prevent'))
        if (prevent) throw new NativeFunctionCodegenError(prevent.loc.start.line,
          `<${node.tag}> 的原生导航不能用 .prevent 取消；请改用 <view> 并在事件处理函数中按条件调用 wx.navigateTo`, parsed.filename)
      }
    }
    if (node.type === 1) guarded ||= node.props.some(prop => prop.type === 7 && prop.exp &&
      (prop.name === 'if' || prop.name === 'else-if' || prop.name === 'for'))
    if (node.type === 1 && node.tagType === 1 && !getInlineSfc(context, node) && resolveUiTag(node.tag, context) === undefined) {
      if (!context.isPage && !explicit && toKebabCase(node.tag) === self) {
        registerSelfComponent(context, node.tag, outputSource, isGenericSfc(parsed))
      }
      if (!guarded && nativeSfcSource(context, node.tag) === context.filename) {
        throw new NativeFunctionCodegenError(node.loc.start.line,
          `递归组件 <${node.tag}> 缺少终止条件；请在自身或祖先节点使用带有终止条件的 v-if 或 v-for`, parsed.filename)
      }
      for (const prop of isGenericNativeSfc(context, node.tag) ? node.props : []) {
        if (prop.type !== 7 || prop.name !== 'bind' || prop.arg?.type !== 4 || !prop.arg.isStatic ||
          /^(?:class$|style$|key$|data-)/.test(prop.arg.content) || !prop.exp) continue
        const { loc } = prop.exp
        const start = loc.start.offset - template!.loc.start.offset
        const end = loc.end.offset - template!.loc.start.offset
        const overlapping = edits.filter(edit => edit.start >= start && edit.end <= end)
        const expression = overlapping.length
          ? applySourceEdits(loc.source, overlapping.map(edit => ({ ...edit, start: edit.start - start, end: edit.end - start }))).trim()
          : prop.exp.type === 4 ? prop.exp.content.trim() : loc.source.trim()
        let ast
        try { ast = parseExpression(expression, { plugins: ['typescript'] }) } catch { continue }
        if (unwrapSetupLiteral(ast)?.type !== 'ObjectExpression') continue
        const value = readStaticScriptValue(ast, true)
        if (value === undefined) {
          throw new NativeFunctionCodegenError(loc.start.line,
            `原生组件属性 “${prop.arg.content}” 无法静态提取内联对象；请绑定 <script setup> 中的 computed 或响应式对象`, parsed.filename)
        }
        let name: string
        do { name = `__fmpInlineObject${++objectIndex}` } while (source.includes(name) || Object.hasOwn(context.data, name))
        context.data[name] = value
        for (const edit of overlapping) edits.splice(edits.indexOf(edit), 1)
        edits.push({ start, end, value: name })
      }
    }
    if (node.type === 0 || node.type === 1) {
      let siblingCondition = false
      for (const child of node.children) {
        if (child.type === 3 || (child.type === 2 && !child.content.trim())) continue
        const branch = child.type === 1 ? child.props.find(prop => prop.type === 7 &&
          (prop.name === 'if' || prop.name === 'else-if' || prop.name === 'else')) : undefined
        visit(child, guarded || (siblingCondition && branch?.type === 7 && branch.name === 'else'))
        siblingCondition = Boolean(branch && branch.type === 7 &&
          (branch.name === 'if' || (siblingCondition && branch.name === 'else-if')))
      }
    }
  }
}

export function isGenericSfc(parsed: ParseResult): boolean {
  return Boolean(parsed.descriptor.scriptSetup?.attrs.generic)
}

export function registerSelfComponent(context: TransformContext, tag: string, outputSource: string, generic?: boolean): void {
  context.components.set(tag, resolve(outputSource))
  registerNativeSfc(context, tag, context.filename, context.emits, undefined, generic)
}
