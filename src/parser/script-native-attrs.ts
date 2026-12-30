import type { NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { isAppComponent, isPageComponent, parseScript, traverseAST } from '@/utils/index.js'
import { isReadableNativeAttr, nativeAttrProperty, slotPresenceKey, slotPresenceProperty } from '@/utils/native-attrs.js'
import { getVueCallName, isSetupDeclaration } from './script-binding-utils.js'
import type { CompositionApiWarning } from './script-composition-api-utils.js'

export interface NativeAttrsReads {
  bindings: Set<string>
  keys: Set<string>
}

export interface NativeSlotsReads {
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

export function lowerStaticUseSlots(
  ast: t.File,
  filename: string,
  isPage = isPageComponent(filename),
  supported = new WeakSet<t.CallExpression>()
) {
  const nativeSlots: NativeSlotsReads = { bindings: new Set(), keys: new Set() }
  const warnings: CompositionApiWarning[] = []
  if (isPage || isAppComponent(filename)) return { nativeSlots, supported, warnings }

  traverseAST(ast, {
    VariableDeclarator(path) {
      const { id, init } = path.node
      if (!isSetupDeclaration(path.parentPath) || !t.isIdentifier(id) || !t.isCallExpression(init) ||
          init.arguments.length || getVueCallName(init, path.scope) !== 'useSlots') return
      const binding = path.scope.getBinding(id.name)
      if (!binding?.constant) return
      nativeSlots.bindings.add(id.name)
      supported.add(init)
      for (const reference of binding.referencePaths) {
        const member = reference.parentPath
        if ((member?.isMemberExpression() || member?.isOptionalMemberExpression()) && member.node.object === reference.node) {
          const key = readAttrsMember(member.node)
          const grand = member.parentPath
          const isCall = Boolean(grand && (grand.isCallExpression() || grand.isOptionalCallExpression()) && grand.node.callee === member.node)
          const isNested = Boolean(grand && (grand.isMemberExpression() || grand.isOptionalMemberExpression()) && grand.node.object === member.node)
          if (key && !isWrite(member) && !isCall && !isNested) {
            nativeSlots.keys.add(key)
            const mapRef = () => t.memberExpression(
              t.memberExpression(t.thisExpression(), t.identifier('data')),
              t.identifier(slotPresenceProperty)
            )
            member.replaceWith(t.callExpression(t.identifier('Boolean'), [
              t.logicalExpression('&&', mapRef(), t.memberExpression(mapRef(), t.identifier(slotPresenceKey(key))))
            ]))
            continue
          }
          warnings.push({
            api: 'useSlots',
            message: '仅支持组件中 const slots = useSlots() 后静态插槽存在性判断（如 slots.footer），不支持调用插槽函数、动态键或读取 slots 对象',
            line: reference.node.loc?.start.line
          })
          if (isCall && grand) grand.replaceWith(t.unaryExpression('void', t.numericLiteral(0)))
          else if (isWrite(member)) reference.replaceWith(t.objectExpression([]))
          else member.replaceWith(t.unaryExpression('void', t.numericLiteral(0)))
          continue
        }
        warnings.push({
          api: 'useSlots',
          message: '仅支持组件中 const slots = useSlots() 后静态插槽存在性判断（如 slots.footer），不支持调用插槽函数、动态键或读取 slots 对象',
          line: reference.node.loc?.start.line
        })
        if (member?.isObjectProperty()) member.node.shorthand = false
        reference.replaceWith(t.objectExpression([]))
      }
    }
  })
  return { nativeSlots, supported, warnings }
}

export function collectScriptUseSlotsInfo(scriptContent?: string): { bindings: Set<string>; keys: Set<string> } {
  const bindings = new Set<string>()
  const keys = new Set<string>()
  if (!scriptContent || !scriptContent.includes('useSlots')) return { bindings, keys }
  try {
    const ast = parseScript(scriptContent)
    traverseAST(ast, {
      VariableDeclarator(path) {
        const { id, init } = path.node
        if (!isSetupDeclaration(path.parentPath) || !t.isIdentifier(id) || !t.isCallExpression(init) ||
            init.arguments.length || getVueCallName(init, path.scope) !== 'useSlots') return
        const binding = path.scope.getBinding(id.name)
        if (!binding?.constant) return
        bindings.add(id.name)
        for (const reference of binding.referencePaths) {
          const member = reference.parentPath
          if (!(member?.isMemberExpression() || member?.isOptionalMemberExpression()) || member.node.object !== reference.node) continue
          const grand = member.parentPath
          if (grand && ((grand.isCallExpression() || grand.isOptionalCallExpression()) && grand.node.callee === member.node ||
              (grand.isMemberExpression() || grand.isOptionalMemberExpression()) && grand.node.object === member.node)) continue
          const key = readAttrsMember(member.node)
          if (key && !isWrite(member)) keys.add(key)
        }
      }
    })
  } catch {
    // Ignore unparseable script blocks during lightweight slot discovery.
  }
  return { bindings, keys }
}

function isWrite(path: NodePath<t.MemberExpression | t.OptionalMemberExpression>): boolean {
  const parent = path.parentPath
  return (parent.isAssignmentExpression() && parent.node.left === path.node) ||
    parent.isUpdateExpression() || parent.isUnaryExpression({ operator: 'delete' })
}
