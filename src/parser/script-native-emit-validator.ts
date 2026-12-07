import * as t from '@babel/types'
import type { Scope } from '@babel/traverse'

export function createValidatedEmit(scope: Scope, method: t.Identifier, definition: t.ObjectExpression): t.FunctionDeclaration {
  const event = scope.generateUidIdentifier('event')
  const args = scope.generateUidIdentifier('args')
  const validators = scope.generateUidIdentifier('validators')
  const validator = scope.generateUidIdentifier('validator')
  const warn = t.memberExpression(t.identifier('console'), t.identifier('warn'))
  const hasOwn = t.memberExpression(t.memberExpression(t.memberExpression(
    t.identifier('Object'), t.identifier('prototype')), t.identifier('hasOwnProperty')), t.identifier('call'))
  const callArgs = () => [t.spreadElement(t.cloneNode(args))]
  const warnForEvent = (message: string) => t.expressionStatement(t.callExpression(warn, [t.templateLiteral(
    [t.templateElement({ raw: `${message} for event "` }), t.templateElement({ raw: '".' }, true)], [event]
  )]))
  return t.functionDeclaration(method, [event, t.restElement(args)], t.blockStatement([
    t.tryStatement(t.blockStatement([
      t.variableDeclaration('const', [t.variableDeclarator(validators, t.cloneNode(definition, true))]),
      t.variableDeclaration('const', [t.variableDeclarator(validator, t.logicalExpression('&&',
        t.callExpression(hasOwn, [validators, event]), t.memberExpression(validators, event, true)))]),
      t.ifStatement(t.logicalExpression('&&',
        t.binaryExpression('===', t.unaryExpression('typeof', validator), t.stringLiteral('function')),
        t.unaryExpression('!', t.callExpression(t.memberExpression(validator, t.identifier('apply')), [t.thisExpression(), args]))),
      warnForEvent('Invalid event arguments: event validation failed'))
    ]), t.catchClause(null, t.blockStatement([warnForEvent('Event validator threw')]))),
    t.returnStatement(t.callExpression(t.memberExpression(t.thisExpression(), t.identifier('triggerEvent')), [event, ...callArgs()]))
  ]))
}
