import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import { recordUnsupportedTemplateFeatures, traverseAST } from '@/utils/index.js'
import { isReadableNativeAttr, nativeAttrProperty } from '@/utils/native-attrs.js'
import { readAttrsMember } from '@/parser/script-native-attrs.js'
import { slotPresenceKey, slotPresenceProperty } from './vue-template-slot-fallback.js'
import type { TransformContext } from '@/types/index.js'

export function applyNativeAttrsToTemplate(source: string, context?: TransformContext, line?: number): string {
  if (!context) return source
  const attrs = context.nativeAttrs
  const hasAttrsBinding = Boolean(attrs && Array.from(attrs.bindings).some(name => source.includes(name)))
  const hasDollarAttrs = source.includes('$attrs')
  const hasDollarSlots = source.includes('$slots')
  if (!hasAttrsBinding && !hasDollarAttrs && !hasDollarSlots) return source
  let expression: t.Expression
  try {
    expression = parseExpression(source)
  } catch {
    return source
  }
  const edits: Array<{ start: number; end: number; replacement: string }> = []
  traverseAST(t.file(t.program([t.expressionStatement(expression)])), {
    ReferencedIdentifier(path) {
      const name = path.node.name
      if (path.scope.hasBinding(name)) return
      const isDollarAttrs = name === '$attrs'
      const isUseAttrs = Boolean(attrs?.bindings.has(name))
      if (isDollarAttrs || isUseAttrs) {
        const parent = path.parentPath
        const member = (parent.isMemberExpression() || parent.isOptionalMemberExpression()) && parent.node.object === path.node
          ? parent.node : undefined
        const key = member ? readAttrsMember(member) : undefined
        const { start, end } = member ?? path.node
        if (start == null || end == null) return
        if (!context.isPage && key && isReadableNativeAttr(key)) {
          const target = context.nativeAttrs ??= { bindings: new Set(), keys: new Set() }
          target.keys.add(key)
          edits.push({ start, end, replacement: nativeAttrProperty(key) })
        } else {
          const capability = isDollarAttrs && context.isPage
            ? '$attrs 仅在组件中可用，页面没有父组件透传属性'
            : isDollarAttrs
              ? '$attrs 仅支持静态 class/style/id/title/role/aria-*/data-* 读取，不能透传 attrs 对象或动态键'
              : 'useAttrs 仅支持静态 class/style/id/title/role/aria-*/data-* 读取，不能透传 attrs 对象或动态键'
          recordUnsupportedTemplateFeatures(context, { capability, ...(line !== undefined && { line }) })
          edits.push({ start, end, replacement: 'null' })
        }
        return
      }
      if (name === '$slots') {
        const parent = path.parentPath
        const memberPath = (parent.isMemberExpression() || parent.isOptionalMemberExpression()) && parent.node.object === path.node
          ? parent : undefined
        const member = memberPath?.node
        const key = member ? readAttrsMember(member) : undefined
        const grandParent = memberPath?.parentPath
        const isCall = Boolean(grandParent && (grandParent.isCallExpression() || grandParent.isOptionalCallExpression()) && grandParent.node.callee === member)
        const isNestedMember = Boolean(grandParent && (grandParent.isMemberExpression() || grandParent.isOptionalMemberExpression()) && grandParent.node.object === member)
        const targetNode = isCall && grandParent ? grandParent.node : member ?? path.node
        const { start, end } = targetNode
        if (start == null || end == null) return
        if (!context.isPage && key && !isCall && !isNestedMember) {
          context.hasNativeSlotPresence = true
          edits.push({ start, end, replacement: `${slotPresenceProperty}.${slotPresenceKey(key)}` })
        } else {
          const capability = context.isPage
            ? '$slots 仅在组件中可用，页面没有父组件插槽'
            : '$slots 仅支持静态插槽存在性判断（如 $slots.footer），不支持调用插槽函数、动态键或读取 $slots 对象'
          recordUnsupportedTemplateFeatures(context, { capability, ...(line !== undefined && { line }) })
          edits.push({ start, end, replacement: 'null' })
        }
      }
    }
  })
  const nonOverlapping: typeof edits = []
  let lastEnd = -1
  for (const edit of edits.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (edit.start < lastEnd) continue
    nonOverlapping.push(edit)
    lastEnd = edit.end
  }
  for (const { start, end, replacement } of nonOverlapping.reverse()) {
    source = source.slice(0, start) + replacement + source.slice(end)
  }
  return source
}
