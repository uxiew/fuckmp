import { parseExpression } from '@babel/parser'
import { VISITOR_KEYS, type Node } from '@babel/types'
import type { TemplateTransformResult } from './template-transformer.js'
import type { TransformContext } from '@/types/index.js'

export function bindWxmlLiteral(value: string, result: TemplateTransformResult, context: TransformContext): string {
  const literals = result.wxmlLiterals ??= { module: literalModuleName(context.templateWxsModules), values: new Map() }
  let key = literals.values.get(value)
  if (!key) {
    key = `s${literals.values.size}`
    literals.values.set(value, key)
  }
  return `${literals.module}.${key}`
}

export function renderLiteralWxmlText(text: string, result: TemplateTransformResult, context: TransformContext): string {
  return /[<>&]|\{\{|}}/.test(text) ? `{{${bindWxmlLiteral(text, result, context)}}}` : text
}

export function renderWxmlString(value: string, result: TemplateTransformResult, context: TransformContext): string {
  return needsWxmlStringBinding(value) ? bindWxmlLiteral(value, result, context) : `'${value}'`
}

export function needsWxmlStringBinding(value: string): boolean {
  return /['"\\<>&{}\x00-\x1f\u2028\u2029]/.test(value)
}

export function finalizeWxmlLiterals(wxml: string, result: TemplateTransformResult, context: TransformContext): string {
  let normalized = ''
  let offset = 0
  const openings = /<!--[^]*?-->|<wxs\b(?:[^"'<>]|"[^"]*"|'[^']*')*?(?<!\/)>[^]*?<\/wxs\s*>|\{\{/g
  for (let token = openings.exec(wxml); token; token = openings.exec(wxml)) {
    if (token[0] !== '{{') continue
    const start = openings.lastIndex
    const end = findInterpolationEnd(wxml, start)
    if (end < 0) continue
    openings.lastIndex = end + 2
    const source = wxml.slice(start, end)
    if (!source.includes('&quot;') && !source.includes('\\')) continue
    const expression = source.replace(/&(quot|amp|lt|gt);/g, (_, entity: string) =>
      ({ quot: '"', amp: '&', lt: '<', gt: '>' })[entity]!)
    const rewritten = rewriteStrings(expression, result, context)
    if (rewritten === undefined) {
      ;(result.uiWarnings ??= []).push({ line: 1, message: '模板降级: 无法转换包含引号实体或转义字符的 WXML 表达式' })
    }
    const safe = rewritten === undefined ? 'null' : /&(?:amp|lt|gt);/.test(source)
      ? rewritten.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : rewritten
    normalized += wxml.slice(offset, start) + safe
    offset = end
  }
  normalized += wxml.slice(offset)
  const literals = result.wxmlLiterals
  if (!literals?.values.size) return normalized
  const entries = [...literals.values].map(([value, key]) => `${key}: ${renderWxsString(value)}`)
  return `<wxs module="${literals.module}">\nmodule.exports = { ${entries.join(', ')} };\n</wxs>\n${normalized}`
}

function renderWxsString(value: string): string {
  const decode = (text: string) => `decodeURIComponent('${encodeURIComponent(text).replace(/['.]/g, char => char === "'" ? '%27' : '%2E')}')`
  try {
    return decode(value)
  } catch {
    return `JSON.parse(${decode(JSON.stringify(value))})`
  }
}

function findInterpolationEnd(wxml: string, start: number): number {
  let depth = 0
  let quote = ''
  for (let i = start; i < wxml.length; i++) {
    const char = wxml[i]!
    const delimiter = wxml.startsWith('&quot;', i) ? '&quot;' : char
    if (quote) {
      if (char === '\\') {
        i += wxml.startsWith('&quot;', i + 1) ? 6 : 1
      } else if (quote === delimiter) {
        quote = ''
        i += delimiter.length - 1
      }
    } else if (delimiter === "'" || delimiter === '"' || delimiter === '&quot;') {
      quote = delimiter
      i += delimiter.length - 1
    } else if (char === '{') {
      depth++
    } else if (char === '}') {
      if (depth > 0) depth--
      else if (wxml[i + 1] === '}') return i
    }
  }
  return -1
}

function literalModuleName(existing?: ReadonlySet<string>): string {
  let module = 'fmpWxmlLiterals'
  for (let i = 2; existing?.has(module); i++) module = `fmpWxmlLiterals${i}`
  return module
}

function rewriteStrings(
  expression: string, result: TemplateTransformResult, context: TransformContext
): string | undefined {
  let ast: Node
  try {
    ast = parseExpression(expression)
  } catch {
    return undefined
  }
  const edits: Array<{ start: number; end: number; value: string }> = []
  let unsupportedKey = false
  function visit(node: Node, parent?: Node) {
    if (node.type === 'StringLiteral' && node.start != null && node.end != null) {
      const { start, end, value } = node
      if (parent?.type === 'ObjectProperty' && parent.key === node && !parent.computed && needsWxmlStringBinding(value)) {
        unsupportedKey = true
        return
      }
      edits.push({ start, end, value: renderWxmlString(value, result, context) })
      return
    }
    const fields = node as unknown as Record<string, Node | Array<Node | null> | undefined>
    for (const prop of VISITOR_KEYS[node.type] ?? []) {
      const child = fields[prop]
      if (Array.isArray(child)) child.forEach(item => { if (item) visit(item, node) })
      else if (child) visit(child, node)
    }
  }
  visit(ast)
  if (unsupportedKey) return undefined
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start)) {
    expression = expression.slice(0, start) + value + expression.slice(end)
  }
  return /["\\]/.test(expression) ? undefined : expression
}
