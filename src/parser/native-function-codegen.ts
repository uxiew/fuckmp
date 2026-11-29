import { parseExpression } from '@babel/parser'
import type { NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { generateCode, traverseAST } from '@/utils/index.js'

type ScriptFunction = t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression

export class NativeFunctionCodegenError extends Error {
  constructor(readonly line: number | undefined, readonly detail: string, filename: string, cause?: unknown) {
    super(`${filename}:${line ?? '?'}: ${detail}`, { cause })
  }
}

export function printNativeFunction(node: ScriptFunction, filename: string, preserveArrow = false): string {
  const root = t.cloneNode(node, true)
  const fn = t.isFunctionDeclaration(root)
    ? t.functionExpression(null, root.params, root.body, root.generator, root.async)
    : root
  const file = t.file(t.program([t.expressionStatement(fn)]))
  let capture: t.Identifier | undefined
  traverseAST(file, {
    enter(path) {
      const current = path.node
      if (t.isTSAsExpression(current) || t.isTSSatisfiesExpression(current) ||
          t.isTSNonNullExpression(current) || t.isTSTypeAssertion(current) || t.isTSInstantiationExpression(current)) {
        path.replaceWith(current.expression)
        return
      }
      if (path.isTSTypeAliasDeclaration() || path.isTSInterfaceDeclaration()) {
        path.remove()
        return
      }
      if ('typeAnnotation' in current) delete current.typeAnnotation
      if ('typeParameters' in current) delete current.typeParameters
      if ('typeArguments' in current) delete current.typeArguments
      if ('returnType' in current) delete current.returnType
      if ('optional' in current && (t.isIdentifier(current) || t.isRestElement(current))) delete current.optional
      if (t.isTypeScript(current)) {
        throw new NativeFunctionCodegenError(current.loc?.start.line ?? node.loc?.start.line, `原生函数不支持 ${current.type}`, filename)
      }
    },
    ThisExpression(path) {
      if (path.node.loc) return
      let parent: NodePath | null = path.parentPath
      while (parent && parent.node !== fn) {
        if ((parent.isFunction() && !parent.isArrowFunctionExpression()) || parent.isClass()) break
        parent = parent.parentPath
      }
      if (!parent || parent.node === fn) return
      const rootPath = path.findParent(ancestor => ancestor.node === fn)
      if (!rootPath) return
      capture ??= rootPath.scope.generateUidIdentifier('fmpInstance')
      path.replaceWith(t.cloneNode(capture))
    }
  })
  if (capture || (!preserveArrow && t.isArrowFunctionExpression(fn))) {
    if (!t.isBlockStatement(fn.body)) fn.body = t.blockStatement([t.returnStatement(fn.body)])
    if (capture) fn.body.body.unshift(t.variableDeclaration('const', [t.variableDeclarator(capture, t.thisExpression())]))
  }
  const output = !preserveArrow && t.isArrowFunctionExpression(fn) && t.isBlockStatement(fn.body)
    ? t.functionExpression(null, fn.params, fn.body, false, fn.async)
    : fn
  try {
    const code = generateCode(output, { comments: false, jsescOption: { quotes: 'single' } }).code.replace(/^function \(/, 'function(')
    parseExpression(code)
    return code
  } catch (error) {
    throw new NativeFunctionCodegenError(node.loc?.start.line, '无法输出原生函数', filename, error)
  }
}
