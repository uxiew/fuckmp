import { parseExpression } from '@babel/parser'
import { basename } from 'node:path'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import type { VueTemplateNode } from '@/parser/vue-template-ast.js'
import { toKebabCase } from '@/transformer/vue-template-node-basic-utils.js'
import { getInlineSfc } from '@/transformer/sfc-inline.js'
import type { ParseResult, TransformContext } from '@/types/index.js'

export function validateSfcStyleModules(parsed: ParseResult): void {
  const style = parsed.descriptor.styles?.find(style => Object.hasOwn(style.attrs, 'module'))
  if (style) {
    throw new NativeFunctionCodegenError(style.loc.start.line,
      '原生 WXSS 不支持 <style module>、$style 或 useCssModule；请改用 <style scoped> 和普通 class', parsed.filename)
  }
}

export function validateSfcTemplateBindings(parsed: ParseResult, context: TransformContext,
  configured?: ReadonlySet<string>, global?: ReadonlySet<string>): void {
  const template = parsed.descriptor.template
  if (!template?.ast) return
  const self = toKebabCase(basename(parsed.filename, '.vue'))
  const explicit = configured?.has(self) || global?.has(self) ||
    [...context.components.keys()].some(tag => toKebabCase(tag) === self)
  visit(template.ast)

  function visit(node: VueTemplateNode): void {
    if (node.type === 1) {
      if (!context.isPage && !explicit && node.tagType === 1 && toKebabCase(node.tag) === self && !getInlineSfc(context, node)) {
        fail(node.loc.start.line, `原生组件不支持按文件名隐式递归 <${node.tag}>；请先将树展开为列表，或使用显式层级组件`)
      }
      for (const prop of node.props) {
        if (prop.type !== 7 || prop.name !== 'bind' || prop.arg?.type !== 4 || !prop.arg.isStatic ||
          /^(?:class$|style$|key$|data-)/.test(prop.arg.content) || !prop.exp) continue
        const source = prop.exp.loc.source.trim()
        if (!/^[{(]/.test(source)) continue
        let object = false
        try { object = parseExpression(source, { plugins: ['typescript'] }).type === 'ObjectExpression' } catch { continue }
        if (object) fail(prop.exp.loc.start.line,
          `原生 WXML 属性 “${prop.arg.content}” 不支持内联对象字面量；请将对象提取为 <script setup> 中的常量或 computed，再绑定变量`)
      }
    }
    if (node.type === 0 || node.type === 1) for (const child of node.children) visit(child)
  }

  function fail(line: number, message: string): never {
    throw new NativeFunctionCodegenError(line, message, parsed.filename)
  }
}
