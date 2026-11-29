/**
 * Vue 3.5 provide / inject 静态父子组件范围解析工具。
 *
 * 仅对可静态确定的字符串 key 进行原生映射：
 * - provide('key', reactiveOrStaticValue) -> 记录 providedValues，父模板透传至子组件 WXML 属性
 * - const x = inject('key', staticDefault?)（仅限 Component，非 Page）-> 映射为原生 Component.properties + computed/observer
 * - 动态 key、Symbol key、动态工厂默认值、Page 级 inject 保留在 AST 中由既有显式降级路径处理
 */

import type { Binding, NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { isPageComponent, traverseAST } from '@/utils/index.js'
import { getVueCallName, isSetupDeclaration } from './script-binding-utils.js'
import { readStaticScriptValue } from './script-static-value.js'

export interface NativeProvideSpec {
  key: string
  valueKind: 'reactive' | 'static'
  expression: string
  staticValue?: unknown
}

export interface NativeInjectSpec {
  key: string
  variable: string
  propName: string
  defaultValue?: unknown
}

export function provideInjectPropName(key: string): string {
  const sanitized = key.replace(/[^a-zA-Z0-9_]/g, '_')
  return `__inject_${sanitized}`
}

export function extractNativeProvideInject(
  ast: t.File,
  filename: string
): { nativeProvides: NativeProvideSpec[]; nativeInjects: NativeInjectSpec[] } {
  const isPage = isPageComponent(filename)
  const reactiveNames = new Set<string>()
  const nativeProvides: NativeProvideSpec[] = []
  const nativeInjects: NativeInjectSpec[] = []
  const injectBindings = new Map<Binding, NativeInjectSpec>()

  traverseAST(ast, {
    VariableDeclarator(path) {
      if (!isSetupDeclaration(path.parentPath)) return
      const { id, init } = path.node
      if (!t.isIdentifier(id) || !t.isCallExpression(init)) return
      const api = getVueCallName(init, path.scope)
      if (api === 'ref' || api === 'shallowRef' || api === 'reactive' || api === 'computed') {
        reactiveNames.add(id.name)
      }
    }
  })

  traverseAST(ast, {
    Program(program) {
      const toRemove: NodePath[] = []

      for (const stmt of program.get('body')) {
        // provide('key', value)
        if (stmt.isExpressionStatement() && stmt.get('expression').isCallExpression()) {
          const callPath = stmt.get('expression') as NodePath<t.CallExpression>
          if (getVueCallName(callPath.node, callPath.scope) === 'provide') {
            const parsed = parseProvideCall(callPath.node, reactiveNames)
            if (parsed) {
              nativeProvides.push(parsed)
              toRemove.push(stmt)
            }
          }
          continue
        }

        // const x = inject('key', defaultVal?) — 仅 Component 支持原生 properties 映射
        if (!isPage && stmt.isVariableDeclaration() && stmt.node.declarations.length === 1) {
          const decl = stmt.node.declarations[0]
          if (decl && t.isIdentifier(decl.id) && t.isCallExpression(decl.init)) {
            if (getVueCallName(decl.init, program.scope) === 'inject') {
              const parsed = parseInjectCall(decl.id.name, decl.init)
              if (parsed) {
                nativeInjects.push(parsed)
                const binding = program.scope.getBinding(decl.id.name)
                if (binding) injectBindings.set(binding, parsed)
                toRemove.push(stmt)
              }
            }
          }
        }
      }

      // 在移除前将函数体内对 inject 变量的引用重写为 this.properties.<propName>
      if (injectBindings.size > 0) {
        for (const [binding, spec] of injectBindings) {
          for (const refPath of binding.referencePaths) {
            if (!refPath.getFunctionParent()) continue
            const propAccess = t.memberExpression(
              t.memberExpression(t.thisExpression(), t.identifier('properties')),
              t.identifier(spec.propName)
            )
            const parent = refPath.parentPath
            if (
              parent?.isMemberExpression() &&
              parent.node.object === refPath.node &&
              !parent.node.computed &&
              t.isIdentifier(parent.node.property, { name: 'value' })
            ) {
              parent.replaceWith(propAccess)
            } else {
              refPath.replaceWith(propAccess)
            }
          }
        }
      }

      for (const stmt of toRemove) {
        stmt.remove()
      }

      if (toRemove.length > 0) {
        program.scope.crawl()
      }
      program.skip()
    }
  })

  return { nativeProvides, nativeInjects }
}

function parseProvideCall(
  node: t.CallExpression,
  reactiveNames: Set<string>
): NativeProvideSpec | null {
  if (node.arguments.length < 2) return null
  const [keyNode, valueNode] = node.arguments
  const key = readStaticScriptValue(keyNode)
  if (typeof key !== 'string' || !key) return null

  if (t.isIdentifier(valueNode) && reactiveNames.has(valueNode.name)) {
    return {
      key,
      valueKind: 'reactive',
      expression: valueNode.name
    }
  }

  const staticValue = readStaticScriptValue(valueNode)
  if (staticValue !== undefined) {
    return {
      key,
      valueKind: 'static',
      expression: '',
      staticValue
    }
  }

  return null
}

function parseInjectCall(
  variable: string,
  node: t.CallExpression
): NativeInjectSpec | null {
  if (node.arguments.length < 1 || node.arguments.length > 2) return null
  const [keyNode, defaultNode] = node.arguments
  const key = readStaticScriptValue(keyNode)
  if (typeof key !== 'string' || !key) return null

  let defaultValue: unknown = undefined
  if (defaultNode) {
    const parsedDefault = readStaticScriptValue(defaultNode)
    if (parsedDefault === undefined) {
      return null
    }
    defaultValue = parsedDefault
  }

  return {
    key,
    variable,
    propName: provideInjectPropName(key),
    ...(defaultValue !== undefined && { defaultValue })
  }
}
