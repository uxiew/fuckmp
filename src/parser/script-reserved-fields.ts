import type { NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { NativeFunctionCodegenError } from './native-function-codegen.js'
import { getVueCallName, getVueImportName, isSetupCall } from './script-binding-utils.js'
import { getStaticPropertyKey } from './script-static-value.js'

const selfInstance = '__fmpSelfInstance'

export function validateReservedScriptFields(ast: t.File, filename: string, lineOffset = 0): void {
  function reject(node: t.Node): never {
    const line = node.loc?.start.line
    throw new NativeFunctionCodegenError(line === undefined ? undefined : line + lineOffset,
      `${selfInstance} 是 .self 的保留字段；请重命名此绑定或属性`, filename)
  }

  function checkProps(node: t.Node | null | undefined): void {
    if (t.isArrayExpression(node)) {
      const prop = node.elements.find(element => t.isStringLiteral(element, { value: selfInstance }))
      if (prop) reject(prop)
    } else if (t.isObjectExpression(node)) {
      for (const prop of node.properties) {
        if (!t.isSpreadElement(prop) && getStaticPropertyKey(prop) === selfInstance) reject(prop.key)
      }
    } else if (t.isTSTypeLiteral(node) || t.isTSInterfaceBody(node)) {
      for (const member of t.isTSTypeLiteral(node) ? node.members : node.body) {
        if (t.isTSPropertySignature(member) && (t.isStringLiteral(member.key, { value: selfInstance }) ||
          (!member.computed && t.isIdentifier(member.key, { name: selfInstance })))) reject(member.key)
      }
    }
  }

  traverseAST(ast, {
    Program(path) {
      const binding = path.scope.getOwnBinding(selfInstance)
      if (binding) reject(binding.identifier)
    },
    CallExpression(path) {
      if (!isSetupCall(path)) return
      const api = getVueCallName(path.node, path.scope)
      const first = path.node.arguments[0]
      if (api === 'defineModel' && t.isStringLiteral(first, { value: selfInstance })) reject(first)
      if (api !== 'defineProps') return
      checkProps(first)
      const param = path.node.typeParameters?.params[0]
      checkProps(param)
      if (t.isTSTypeReference(param) && t.isIdentifier(param.typeName)) {
        const name = param.typeName.name
        const declaration = ast.program.body.find(node => (t.isTSInterfaceDeclaration(node) || t.isTSTypeAliasDeclaration(node)) &&
          node.id.name === name)
        if (t.isTSInterfaceDeclaration(declaration)) checkProps(declaration.body)
        if (t.isTSTypeAliasDeclaration(declaration)) checkProps(declaration.typeAnnotation)
      }
    },
    ExportDefaultDeclaration(path) {
      let options: NodePath | undefined = path.get('declaration')
      if (options.isCallExpression() && t.isIdentifier(options.node.callee)) {
        const name = options.node.callee.name
        const binding = options.scope.getBinding(name)
        if (binding ? getVueImportName(binding.path) === 'defineComponent' : name === 'defineComponent') {
          options = options.get('arguments')[0]
        }
      }
      if (!options?.isObjectExpression()) return
      for (const property of options.get('properties')) {
        if (!property.isObjectProperty() && !property.isObjectMethod()) continue
        const key = getStaticPropertyKey(property.node)
        if (property.isObjectProperty() && (key === 'props' || key === 'computed' || key === 'methods')) {
          checkProps(property.node.value)
        }
        if (key !== 'data' && key !== 'setup') continue
        const factory = property.isObjectMethod() ? property : property.get('value')
        if (factory.isArrowFunctionExpression() && !t.isBlockStatement(factory.node.body)) {
          checkProps(factory.node.body)
        }
        if (factory.isFunction()) factory.traverse({
          Function(nested) { nested.skip() },
          ReturnStatement(result) { if (t.isObjectExpression(result.node.argument)) checkProps(result.node.argument) }
        })
      }
    }
  })
}
