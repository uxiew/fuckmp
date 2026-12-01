import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import { generateCode, traverseAST } from '@/utils/index.js'
import type { TransformContext } from '@/types/index.js'
import type { TemplateTransformResult } from './template-transformer.js'
import { isLoopAlias, type ModelLoop } from './vue-template-model-path.js'

export function lowerInlineUpdate(source: string, context: TransformContext, result: TemplateTransformResult, loops: readonly ModelLoop[]): string | undefined {
  try {
    const expression = parseExpression(source)
    if (!t.isAssignmentExpression(expression) && !t.isUpdateExpression(expression)) return undefined
    const target = t.isAssignmentExpression(expression) ? expression.left : expression.argument
    if (!t.isIdentifier(target) || isLoopAlias(target.name, loops) || context.reactiveVariables?.get(target.name)?.type !== 'ref') return undefined
    const refRead = (name: string) => t.memberExpression(t.memberExpression(t.thisExpression(), t.identifier(name)), t.identifier('value'))
    const file = t.file(t.program([t.expressionStatement(expression)]))
    let supported = true
    traverseAST(file, {
      ReferencedIdentifier(path) {
        const name = path.node.name
        if (path.isIdentifier() && isLoopAlias(name, loops)) { supported = false; return }
        if (name === '$event') path.replaceWith(t.identifier('event'))
        else if (context.reactiveVariables?.get(name)?.type === 'ref') path.replaceWith(refRead(name))
        else if (!path.scope.hasBinding(name) && !['undefined', 'NaN', 'Infinity'].includes(name)) supported = false
      }
    })
    if (!supported) return undefined
    if (t.isAssignmentExpression(expression)) expression.left = refRead(target.name)
    else expression.argument = refRead(target.name)
    const handlers = result.inlineUiEventHandlers ??= new Map()
    let index = handlers.size
    let name: string
    do { name = `_fmpInlineUpdate${++index}` }
    while (result.eventHandlers.has(name) || Object.hasOwn(context.methods, name))
    handlers.set(name, `function(event) { ${generateCode(expression).code}; }`)
    return name
  } catch {
    return undefined
  }
}
