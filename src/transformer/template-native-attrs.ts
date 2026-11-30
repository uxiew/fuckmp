import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import { recordUnsupportedTemplateFeatures, traverseAST } from '@/utils/index.js'
import { isReadableNativeAttr, nativeAttrProperty } from '@/utils/native-attrs.js'
import { readAttrsMember } from '@/parser/script-native-attrs.js'
import type { TransformContext } from '@/types/index.js'

export function applyNativeAttrsToTemplate(source: string, context?: TransformContext): string {
  const attrs = context?.nativeAttrs
  if (!attrs || !Array.from(attrs.bindings).some(name => source.includes(name))) return source
  let expression: t.Expression
  try {
    expression = parseExpression(source)
  } catch {
    return source
  }
  const edits: Array<{ start: number; end: number; replacement: string }> = []
  traverseAST(t.file(t.program([t.expressionStatement(expression)])), {
    ReferencedIdentifier(path) {
      if (!attrs.bindings.has(path.node.name) || path.scope.hasBinding(path.node.name)) return
      const parent = path.parentPath
      const member = (parent.isMemberExpression() || parent.isOptionalMemberExpression()) && parent.node.object === path.node
        ? parent.node : undefined
      const key = member ? readAttrsMember(member) : undefined
      const { start, end } = member ?? path.node
      if (start == null || end == null) return
      if (key && isReadableNativeAttr(key)) {
        attrs.keys.add(key)
        edits.push({ start, end, replacement: nativeAttrProperty(key) })
      } else {
        recordUnsupportedTemplateFeatures(context, 'useAttrs 仅支持静态 class/style/id/title/role/aria-*/data-* 读取，不能透传 attrs 对象或动态键')
        edits.push({ start, end, replacement: 'null' })
      }
    }
  })
  for (const { start, end, replacement } of edits.sort((a, b) => b.start - a.start || a.end - b.end)) {
    source = source.slice(0, start) + replacement + source.slice(end)
  }
  return source
}
