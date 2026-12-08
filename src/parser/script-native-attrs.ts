import type { NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { isAppComponent, isPageComponent, traverseAST } from '@/utils/index.js'
import { isReadableNativeAttr, nativeAttrProperty } from '@/utils/native-attrs.js'
import { getVueCallName, isSetupDeclaration } from './script-binding-utils.js'
import type { CompositionApiWarning } from './script-composition-api-utils.js'

export interface NativeAttrsReads {
  bindings: Set<string>
  keys: Set<string>
}

export function readAttrsMember(member: t.MemberExpression | t.OptionalMemberExpression): string | undefined {
  return member.computed
    ? t.isStringLiteral(member.property) ? member.property.value : undefined
    : t.isIdentifier(member.property) ? member.property.name : undefined
}

export function lowerStaticUseAttrs(ast: t.File, filename: string, isPage = isPageComponent(filename)) {
  const nativeAttrs: NativeAttrsReads = { bindings: new Set(), keys: new Set() }
  const supported = new WeakSet<t.CallExpression>()
  const warnings: CompositionApiWarning[] = []
  if (isPage || isAppComponent(filename)) return { nativeAttrs, supported, warnings }

  traverseAST(ast, {
    VariableDeclarator(path) {
      const { id, init } = path.node
      if (!isSetupDeclaration(path.parentPath) || !t.isIdentifier(id) || !t.isCallExpression(init) ||
          init.arguments.length || getVueCallName(init, path.scope) !== 'useAttrs') return
      const binding = path.scope.getBinding(id.name)
      if (!binding?.constant) return
      nativeAttrs.bindings.add(id.name)
      supported.add(init)
      for (const reference of binding.referencePaths) {
        const member = reference.parentPath
        if ((member?.isMemberExpression() || member?.isOptionalMemberExpression()) && member.node.object === reference.node) {
          const key = readAttrsMember(member.node)
          if (key && isReadableNativeAttr(key) && !isWrite(member)) {
            nativeAttrs.keys.add(key)
            member.replaceWith(t.memberExpression(t.memberExpression(t.thisExpression(), t.identifier('data')),
              t.identifier(nativeAttrProperty(key))))
            continue
          }
        }
        warnings.push({ api: 'useAttrs', message: '仅支持组件中 useAttrs() 的静态 class/style/id/title/role/aria-*/data-* 读取；动态键或 attrs 对象不能透传', line: reference.node.loc?.start.line })
        if ((member?.isMemberExpression() || member?.isOptionalMemberExpression()) && member.node.object === reference.node) {
          if (isWrite(member)) {
            reference.replaceWith(t.objectExpression([]))
          } else member.replaceWith(t.unaryExpression('void', t.numericLiteral(0)))
        } else {
          if (member?.isObjectProperty()) member.node.shorthand = false
          reference.replaceWith(t.objectExpression([]))
        }
      }
    }
  })
  return { nativeAttrs, supported, warnings }
}

function isWrite(path: NodePath<t.MemberExpression | t.OptionalMemberExpression>): boolean {
  const parent = path.parentPath
  return (parent.isAssignmentExpression() && parent.node.left === path.node) ||
    parent.isUpdateExpression() || parent.isUnaryExpression({ operator: 'delete' })
}
