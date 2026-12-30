import { parseExpression } from '@babel/parser'
import { isExpression, type Expression } from '@babel/types'
import type { SetupStaticValue } from '@/types/compiler.js'
import type { TransformContext } from '@/types/index.js'
import { readStaticScriptValue } from '@/parser/script-static-value.js'
import type { TemplateTransformResult } from './template-transformer.js'
import { needsWxmlStringBinding, renderWxmlString } from './wxml-literals.js'
import { buildDynamicClassExpression } from './vue-template-node-basic-utils.js'

type BindingKind = 'class' | 'style'

export function transformVueTemplateClassBinding(
  staticClass: string, dynamicClass: string, result: TemplateTransformResult, context: TransformContext
): string {
  const node = parseBindingExpression(dynamicClass)
  if (!node) return staticClass ? `class="${staticClass}"` : ''
  const source = (expression: Expression) => dynamicClass.slice(expression.start ?? 0, expression.end ?? 0)
  const staticValue = readStaticScriptValue(node)
  if (staticValue !== undefined) {
    const value = [staticClass, normalizeStaticClass(staticValue)].filter(Boolean).join(' ')
    if (!value) return ''
    return `class="${needsWxmlStringBinding(value) ? `{{${renderWxmlString(value, result, context)}}}` : value}"`
  }
  let dynamic: string
  if (node.type === 'ObjectExpression' && node.properties.length === 1) {
    const property = node.properties[0]
    if (property?.type === 'ObjectProperty' && !property.computed && isExpression(property.value) &&
      (property.key.type === 'Identifier' || property.key.type === 'StringLiteral')) {
      const key = renderWxmlString((property.key.type === 'Identifier' ? property.key.name : property.key.value).trim(), result, context)
      const condition = source(property.value)
      dynamic = `${property.value.type === 'ConditionalExpression' ? '(' + condition + ')' : condition} ? ${key} : ''`
    } else dynamic = renderNormalizedBinding('class', node, dynamicClass, result, context)
  } else if (canInlineClass(node)) {
    dynamic = buildDynamicClassExpression(dynamicClass)
  } else {
    dynamic = renderNormalizedBinding('class', node, dynamicClass, result, context)
  }
  const expression = staticClass ? `${renderWxmlString(staticClass, result, context)} + ' ' + (${dynamic})` : dynamic
  return `class="{{${escapeAttributeExpression(expression)}}}"`
}

function canInlineClass(node: Expression): boolean {
  if (node.type === 'StringLiteral') return !needsWxmlStringBinding(node.value) && node.value === node.value.trim()
  if (node.type === 'ArrayExpression') {
    return node.elements.length > 0 && node.elements.every(element => !!element && element.type !== 'SpreadElement' && canInlineClass(element))
  }
  if (node.type !== 'ObjectExpression' || !node.properties.length) return false
  const keys = new Set<string>()
  return node.properties.every(property => {
    if (property.type !== 'ObjectProperty' || property.computed || !isExpression(property.value) ||
      property.value.type === 'ConditionalExpression') return false
    const key = property.key.type === 'Identifier' ? property.key.name
      : property.key.type === 'StringLiteral' ? property.key.value : ''
    if (!key || key !== key.trim() || needsWxmlStringBinding(key) || keys.has(key)) return false
    keys.add(key)
    return true
  })
}

export function transformVueTemplateStyleBinding(
  staticStyle: string, dynamicStyle: string, result: TemplateTransformResult, context: TransformContext, leadingStyle?: string
): string {
  const segments = [
    leadingStyle ?? '',
    staticStyle.trim(),
    formatDynamicStyleExpression(dynamicStyle, result, context)
  ].filter(Boolean)

  return segments.length ? `style="${joinStyleSegments(segments)}"` : ''
}

function formatDynamicStyleExpression(expression: string, result: TemplateTransformResult, context: TransformContext): string {
  const node = parseBindingExpression(expression)
  if (!node || node.type === 'NullLiteral' || node.type === 'BooleanLiteral' || node.type === 'NumericLiteral') return ''
  const staticValue = renderStaticStyleExpression(node, expression, result, context, new Set())
  if (staticValue !== undefined) return staticValue
  const literal = readStaticScriptValue(node)
  if (literal !== undefined) {
    const css = normalizeStaticStyle(literal)
    return needsWxmlStringBinding(css) ? `{{${renderWxmlString(css, result, context)}}}` : css
  }
  return `{{${escapeAttributeExpression(renderNormalizedBinding('style', node, expression, result, context))}}}`
}

function renderStaticStyleExpression(
  node: Expression, source: string, result: TemplateTransformResult, context: TransformContext, seen: Set<string>, array = false
): string | undefined {
  const literal = (value: string) => needsWxmlStringBinding(value)
    ? `{{${renderWxmlString(value, result, context)}}}` : value
  const text = readStaticStyleScalar(node)
  if (typeof text === 'string') {
    if (array) {
      for (const part of text.split(';').filter(item => item.trim())) {
        const name = part.match(/^\s*([-\w]+)\s*:/)?.[1]
        if (!name || seen.has(cssProperty(name))) return undefined
        seen.add(cssProperty(name))
      }
    }
    return literal(text)
  }
  if (node.type === 'ArrayExpression') {
    const entries: string[] = []
    for (const child of node.elements) {
      if (!child || child.type === 'SpreadElement') return undefined
      const entry = renderStaticStyleExpression(child, source, result, context, seen, true)
      if (entry === undefined) return undefined
      if (entry) entries.push(entry)
    }
    return joinStyleSegments(entries)
  }
  const knownString = (value: Expression): value is Extract<Expression, { type: 'Identifier' }> =>
    value.type === 'Identifier' && typeof context.data?.[value.name] === 'string' && !context.reactiveVariables?.has(value.name)
  if (!array && knownString(node)) {
    return `{{${node.name}}}`
  }
  if (node.type !== 'ObjectExpression') return undefined
  const declarations: string[] = []
  for (const property of node.properties) {
    if (property.type !== 'ObjectProperty' || property.computed || !isExpression(property.value)) return undefined
    const key = property.key.type === 'Identifier' ? property.key.name : property.key.type === 'StringLiteral' ? property.key.value : ''
    if (!/^[-a-zA-Z][\w-]*$/.test(key)) return undefined
    const name = cssProperty(key)
    if (seen.has(name)) return undefined
    seen.add(name)
    const render = (value: Expression): string | undefined => {
      const scalar = readStaticStyleScalar(value)
      if (typeof scalar === 'string') return literal(scalar)
      if (knownString(value)) return `{{${value.name}}}`
      if (typeof scalar === 'number') return cssNumber(name, scalar)
      return undefined
    }
    const value = property.value
    if (value.type === 'NullLiteral' || value.type === 'BooleanLiteral') continue
    let css = render(value)
    if (css === undefined && value.type === 'ConditionalExpression' && render(value.consequent) !== undefined && render(value.alternate) !== undefined &&
      (value.consequent.type === 'StringLiteral' && value.alternate.type === 'StringLiteral' || cssNumber(name, 1) === '1')) {
      css = `{{${escapeAttributeExpression(source.slice(value.start ?? 0, value.end ?? 0))}}}`
    }
    if (css === undefined) return undefined
    declarations.push(`${name}: ${css};`)
  }
  return declarations.join(' ')
}

function readStaticStyleScalar(node: Expression): string | number | undefined {
  const value = readStaticStyleValue(node)
  return typeof value === 'string' || typeof value === 'number' ? value : undefined
}

function readStaticStyleValue(node: Expression): SetupStaticValue | undefined {
  const value = readStaticScriptValue(node)
  if (value !== undefined) return value
  if (node.type === 'UnaryExpression') {
    const arg = readStaticStyleValue(node.argument)
    if (arg === undefined || typeof arg === 'object') return undefined
    if (node.operator === '!') return !arg
    if (node.operator === '-' || node.operator === '+') {
      const num = node.operator === '-' ? -Number(arg) : Number(arg)
      return Number.isFinite(num) ? num : undefined
    }
    return undefined
  }
  if (node.type === 'ConditionalExpression') {
    const test = readStaticStyleValue(node.test)
    return test === undefined ? undefined : readStaticStyleValue(test ? node.consequent : node.alternate)
  }
  if (node.type === 'LogicalExpression') {
    const left = readStaticStyleValue(node.left)
    if (left === undefined) return undefined
    if (node.operator === '||') return left ? left : readStaticStyleValue(node.right)
    if (node.operator === '&&') return left ? readStaticStyleValue(node.right) : left
    return left !== null ? left : readStaticStyleValue(node.right)
  }
  if (node.type !== 'BinaryExpression' || !isExpression(node.left)) return undefined
  if (node.operator === '===' || node.operator === '!==' || node.operator === '==' || node.operator === '!=') {
    const left = readStaticStyleValue(node.left)
    const right = readStaticStyleValue(node.right)
    if (
      left === undefined ||
      right === undefined ||
      (left !== null && typeof left === 'object') ||
      (right !== null && typeof right === 'object')
    ) {
      return undefined
    }
    if (node.operator === '===') return left === right
    if (node.operator === '!==') return left !== right
    return node.operator === '==' ? left == right : left != right
  }
  const left = readStaticStyleScalar(node.left)
  const right = readStaticStyleScalar(node.right)
  if (left === undefined || right === undefined) return undefined
  switch (node.operator) {
    case '+': {
      if (typeof left === 'string' || typeof right === 'string') return String(left) + String(right)
      const sum = left + right
      return Number.isFinite(sum) ? sum : undefined
    }
    case '-': {
      const diff = Number(left) - Number(right)
      return Number.isFinite(diff) ? diff : undefined
    }
    case '*': {
      const prod = Number(left) * Number(right)
      return Number.isFinite(prod) ? prod : undefined
    }
    case '/': {
      const divisor = Number(right)
      if (divisor === 0) return undefined
      const quot = Number(left) / divisor
      return Number.isFinite(quot) ? quot : undefined
    }
    case '%': {
      const divisor = Number(right)
      if (divisor === 0) return undefined
      const rem = Number(left) % divisor
      return Number.isFinite(rem) ? rem : undefined
    }
    case '<':
      return Number(left) < Number(right)
    case '<=':
      return Number(left) <= Number(right)
    case '>':
      return Number(left) > Number(right)
    case '>=':
      return Number(left) >= Number(right)
    default:
      return undefined
  }
}

function joinStyleSegments(segments: string[]): string {
  return segments
    .map((segment, index) => {
      const trimmed = segment.trim()
      if (index < segments.length - 1 && trimmed && !trimmed.endsWith(';')) {
        return `${trimmed};`
      }
      return trimmed
    })
    .join(' ')
}

function escapeAttributeExpression(expression: string): string {
  return expression.replace(/"/g, '&quot;')
}

const unitless = 'animation-iteration-count aspect-ratio border-image-outset border-image-slice border-image-width box-flex box-flex-group box-ordinal-group column-count columns fill-opacity flex flex-grow flex-negative flex-order flex-positive flex-shrink flood-opacity font-weight grid-area grid-column grid-column-end grid-column-span grid-column-start grid-row grid-row-end grid-row-span grid-row-start line-clamp line-height opacity order orphans scale stop-opacity stroke-dasharray stroke-dashoffset stroke-miterlimit stroke-opacity stroke-width tab-size widows z-index zoom'

export function cssProperty(name: string): string {
  return name.startsWith('--') ? name : name.replace(/[A-Z]/g, char => '-' + char.toLowerCase()).replace(/^ms-/, '-ms-')
}

export function cssNumber(name: string, value: number): string {
  const property = name.replace(/^-(webkit|moz|ms|o)-/, '')
  return String(value) + (value !== 0 && !property.startsWith('--') && unitless.split(' ').indexOf(property) === -1 ? 'px' : '')
}

export function normalizeStaticClass(value: SetupStaticValue): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) return value.map(normalizeStaticClass).filter(Boolean).join(' ')
  return value && typeof value === 'object' ? Object.keys(value).filter(key => value[key]).join(' ').trim() : ''
}

export function normalizeStaticStyle(value: SetupStaticValue): string {
  if (typeof value === 'string') return value
  const properties = new Map<string, SetupStaticValue>()
  function merge(entry: SetupStaticValue) {
    if (Array.isArray(entry)) entry.forEach(merge)
    else if (typeof entry === 'string') {
      for (const item of entry.split(/;(?![^(]*[)])/)) {
        const colon = item.indexOf(':')
        if (colon !== -1) properties.set(cssProperty(item.slice(0, colon).trim()), item.slice(colon + 1).trim())
      }
    } else if (entry && typeof entry === 'object') {
      for (const [name, property] of Object.entries(entry)) properties.set(cssProperty(name), property)
    }
  }
  function declaration(name: string, property: SetupStaticValue): string {
    if (Array.isArray(property)) return property.map(item => declaration(name, item)).join('')
    return typeof property === 'string' || typeof property === 'number'
      ? `${name}: ${typeof property === 'number' ? cssNumber(name, property) : property};` : ''
  }
  merge(value)
  return Array.from(properties, ([name, property]) => declaration(name, property)).join('')
}

export function useBindingNormalizer(
  kind: BindingKind, expression: string, result: TemplateTransformResult, context: TransformContext, encoded = false
): string {
  if (!result.wxmlBindingNormalization) {
    let module = 'fmpBindings'
    for (let i = 2; context.templateWxsModules?.has(module); i++) module = 'fmpBindings' + i
    result.wxmlBindingNormalization = { module, kinds: new Set() }
  }
  const { module, kinds } = result.wxmlBindingNormalization
  kinds.add(kind)
  return `${module}.${kind === 'class' ? 'classes' : 'styles'}(${expression}${encoded ? ', true' : ''})`
}

export function renderNormalizedBinding(
  kind: BindingKind, node: Expression, source: string, result: TemplateTransformResult, context: TransformContext
): string {
  const encode = (value: Expression): string => {
    if (value.type === 'StringLiteral') return `[0, ${renderWxmlString(value.value, result, context)}]`
    if (value.type === 'ArrayExpression') {
      return `[1, [${value.elements.map(element => element && element.type !== 'SpreadElement' ? encode(element) : '[0, null]').join(', ')}]]`
    }
    if (value.type === 'ObjectExpression' && value.properties.every(property =>
      property.type === 'ObjectProperty' && !property.computed &&
      (property.key.type === 'Identifier' || property.key.type === 'StringLiteral' || property.key.type === 'NumericLiteral'))) {
      return `[2, [${value.properties.map(property => {
        if (property.type !== 'ObjectProperty') return ''
        const key = property.key.type === 'Identifier' ? property.key.name
          : property.key.type === 'StringLiteral' || property.key.type === 'NumericLiteral' ? String(property.key.value) : ''
        return `[${renderWxmlString(key, result, context)}, ${source.slice(property.value.start ?? 0, property.value.end ?? 0)}]`
      }).join(', ')}]]`
    }
    return `[0, (${source.slice(value.start ?? 0, value.end ?? 0)})]`
  }
  return useBindingNormalizer(kind, encode(node), result, context, true)
}

export function parseBindingExpression(expression: string): Expression | undefined {
  try {
    return parseExpression(expression)
  } catch {
    return undefined
  }
}

export function renderBindingNormalizer(result: TemplateTransformResult): string {
  const binding = result.wxmlBindingNormalization
  if (!binding) return ''
  const { module, kinds } = binding
  return `<wxs module="${module}">
${objectPairsWxs}
${kinds.has('class') ? normalizeClassWxs : ''}
${kinds.has('style') ? normalizeStyleWxs : ''}
module.exports = { ${[...kinds].map(kind => kind === 'class' ? 'classes: classes' : 'styles: styles').join(', ')} };
</wxs>
`
}

const objectPairsWxs = `function isArray(value) { return value && value.constructor === 'Array'; }
function pairs(value) {
  var text = JSON.stringify(value);
  var out = [];
  var depth = 0;
  var start = -1;
  var key = true;
  for (var i = 0; i < text.length; i++) {
    var ch = text.charAt(i);
    if (start !== -1) {
      if (ch.charCodeAt(0) === 92) i++;
      else if (ch === '"') {
        if (depth === 1 && key) {
          var name = JSON.parse(text.slice(start, i + 1));
          out.push([name, value[name]]);
          key = false;
        }
        start = -1;
      }
    } else if (ch === '"') start = i;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    else if (ch === ',' && depth === 1) key = true;
  }
  return out;
}`

const normalizeClassWxs = `function classes(value, encoded) {
  var kind = encoded ? value[0] : 0;
  if (encoded) value = value[1];
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object') return '';
  var out = [];
  var i;
  if (kind === 1 || (kind === 0 && isArray(value))) {
    for (i = 0; i < value.length; i++) {
      var entry = classes(value[i], kind === 1);
      if (entry) out.push(entry);
    }
  } else {
    var entries = kind === 2 ? value : pairs(value);
    for (i = 0; i < entries.length; i++) if (entries[i] && entries[i][1]) out.push(entries[i][0]);
  }
  return out.join(' ').trim();
}`

const normalizeStyleWxs = `var unitless = ' ${unitless} ';
function declaration(name, value) {
  if (isArray(value)) {
    var out = '';
    for (var i = 0; i < value.length; i++) out += declaration(name, value[i]);
    return out;
  }
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  if (typeof value === 'number' && value !== 0 && name.slice(0, 2) !== '--') {
    var property = name.replace(getRegExp('^-(webkit|moz|ms|o)-'), '');
    if (unitless.indexOf(' ' + property + ' ') === -1) value += 'px';
  }
  return name + ': ' + value + ';';
}
function mergeStyles(value, names, values, encoded) {
  var kind = encoded ? value[0] : 0;
  if (encoded) value = value[1];
  if (!value) return;
  if (kind === 1 || (kind === 0 && isArray(value))) {
    for (var i = 0; i < value.length; i++) mergeStyles(value[i], names, values, kind === 1);
    return;
  }
  var entries = [];
  if (typeof value === 'string') {
    var list = value.split(getRegExp(';(?![^(]*[)])'));
    for (var j = 0; j < list.length; j++) {
      var colon = list[j].indexOf(':');
      if (colon !== -1) entries.push([list[j].slice(0, colon).trim(), list[j].slice(colon + 1).trim()]);
    }
  } else if (typeof value === 'object') entries = kind === 2 ? value : pairs(value);
  for (var k = 0; k < entries.length; k++) {
    if (!entries[k]) continue;
    var name = entries[k][0];
    if (name.slice(0, 2) !== '--') {
      var css = '';
      for (var c = 0; c < name.length; c++) {
        var ch = name.charAt(c);
        css += ch.toLowerCase() === ch ? ch : '-' + ch.toLowerCase();
      }
      name = css.slice(0, 3) === 'ms-' ? '-' + css : css;
    }
    var index = names.indexOf(name);
    if (index === -1) {
      index = names.length;
      names.push(name);
    }
    values[index] = entries[k][1];
  }
}
function styles(value, encoded) {
  if (encoded && value[0] === 0 && typeof value[1] === 'string') return value[1];
  if (typeof value === 'string') return value;
  var names = [], values = [], out = '';
  mergeStyles(value, names, values, encoded);
  for (var i = 0; i < names.length; i++) out += declaration(names[i], values[i]);
  return out;
}`
