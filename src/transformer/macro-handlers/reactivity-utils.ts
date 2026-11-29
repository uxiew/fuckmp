import type { Node } from '@babel/types'
import type { StaticValue } from '@/parser/script-static-value.js'

/**
 * 提取响应式宏中的字面量值。
 */
export function extractReactivityLiteralValue(node: Node): StaticValue {
  switch (node.type) {
    case 'StringLiteral':
      return node.value
    case 'NumericLiteral':
      return node.value
    case 'BooleanLiteral':
      return node.value
    case 'NullLiteral':
      return null
    case 'ArrayExpression':
      return node.elements.map(el => el ? extractReactivityLiteralValue(el) : null)
    case 'ObjectExpression': {
      const obj: Record<string, StaticValue> = {}
      node.properties.forEach(prop => {
        if (prop.type === 'ObjectProperty') {
          const key = getReactivityPropertyKey(prop.key)
          obj[key] = extractReactivityLiteralValue(prop.value)
        }
      })
      return obj
    }
    case 'Identifier':
      return `{{${node.name}}}`
    default:
      return null
  }
}

/**
 * 获取响应式宏对象属性键名。
 */
export function getReactivityPropertyKey(keyNode: Node): string {
  if (keyNode.type === 'Identifier') {
    return keyNode.name
  } else if (keyNode.type === 'StringLiteral') {
    return keyNode.value
  }
  return 'unknown'
}

/**
 * 提取响应式宏中的函数体代码。
 */
export function extractReactivityFunctionBody(funcNode: Node): string {
  if (!('body' in funcNode) || !funcNode.body) throw new Error('computed 需要函数体')
  if (!Array.isArray(funcNode.body) && funcNode.body.type === 'BlockStatement') {
    return funcNode.body.body
      .map((stmt: Node) => generateReactivityStatementCode(stmt))
      .join('\n')
  }

  return `return ${generateReactivityExpressionCode(Array.isArray(funcNode.body) ? undefined : funcNode.body)}`
}

/**
 * 按旧逻辑提取响应式计算属性依赖。
 */
export function extractReactivityDependencies(funcNode: Node): string[] {
  const dependencies: Set<string> = new Set()

  traverseReactivityNode('body' in funcNode ? funcNode.body : undefined, node => {
    if ('type' in node && node.type === 'Identifier' && 'name' in node && typeof node.name === 'string' && node.name !== 'this') {
      dependencies.add(node.name)
    }
  })

  return Array.from(dependencies)
}

/**
 * 生成响应式宏语句代码。
 */
export function generateReactivityStatementCode(stmt: Node): string {
  switch (stmt.type) {
    case 'ReturnStatement':
      return `return ${generateReactivityExpressionCode(stmt.argument)}`
    case 'ExpressionStatement':
      return generateReactivityExpressionCode(stmt.expression)
    default:
      return '// 未支持的语句类型'
  }
}

/**
 * 生成响应式宏表达式代码。
 */
export function generateReactivityExpressionCode(expr: Node | null | undefined): string {
  if (!expr) return ''

  switch (expr.type) {
    case 'Identifier':
      return `this.data.${expr.name}`
    case 'MemberExpression': {
      const object = generateReactivityExpressionCode(expr.object)
      const property = expr.computed
        ? `[${generateReactivityExpressionCode(expr.property)}]`
        : `.${'name' in expr.property ? expr.property.name : undefined}`
      return `${object}${property}`
    }
    case 'BinaryExpression': {
      const left = generateReactivityExpressionCode(expr.left)
      const right = generateReactivityExpressionCode(expr.right)
      return `${left} ${expr.operator} ${right}`
    }
    case 'CallExpression': {
      const callee = generateReactivityExpressionCode(expr.callee)
      const args = expr.arguments.map(arg => generateReactivityExpressionCode(arg)).join(', ')
      return `${callee}(${args})`
    }
    case 'StringLiteral':
      return `'${expr.value}'`
    case 'NumericLiteral':
      return expr.value.toString()
    case 'BooleanLiteral':
      return expr.value.toString()
    case 'ObjectExpression': {
      const properties = expr.properties.map(prop => {
        if (prop.type === 'ObjectProperty') {
          const key = prop.key.type === 'Identifier' ? prop.key.name : generateReactivityExpressionCode(prop.key)
          const value = generateReactivityExpressionCode(prop.value)
          return `${key}: ${value}`
        }
        return ''
      }).filter(Boolean)
      return `{ ${properties.join(', ')} }`
    }
    case 'ArrayExpression': {
      const elements = expr.elements.map(el => el ? generateReactivityExpressionCode(el) : 'null')
      return `[${elements.join(', ')}]`
    }
    default:
      return '/* 未支持的表达式 */'
  }
}

/**
 * 深度遍历响应式宏 AST 节点。
 */
function traverseReactivityNode(node: unknown, visitor: (node: object) => void): void {
  if (!node || typeof node !== 'object') return

  visitor(node)

  Object.values(node).forEach(value => {
    if (Array.isArray(value)) {
      value.forEach(item => traverseReactivityNode(item, visitor))
    } else if (value && typeof value === 'object') {
      traverseReactivityNode(value, visitor)
    }
  })
}
