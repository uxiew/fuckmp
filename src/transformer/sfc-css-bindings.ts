import postcss from 'postcss'
import type { TransformContext } from '@/types/index.js'
import { generateStyleScopeId } from './style-transformer-utils.js'

const bindings = new WeakMap<TransformContext, Map<string, string>>()

export function registerSfcCssBindings(context: TransformContext, expressions: readonly string[]): void {
  if (expressions.length) {
    const scope = generateStyleScopeId(context.sourcePath ?? context.filename)
    bindings.set(context, new Map(expressions.map((expression, index) => [expression, `--fmp-css-${scope}-${index}`])))
  }
}

export function getSfcCssBindings(context: TransformContext): ReadonlyMap<string, string> | undefined {
  return bindings.get(context)
}

export function lowerSfcCssBindings(css: string, context: TransformContext): string {
  const names = bindings.get(context)
  if (!names?.size || !css.includes('v-bind')) return css
  const root = postcss.parse(css)
  root.walkDecls(declaration => {
    const source = declaration.value
    const matches = /v-bind\s*\(/g
    let end = 0
    let value = ''
    for (const match of source.matchAll(matches)) {
      const start = match.index + match[0].length
      if (start <= end) continue
      const close = findBindingEnd(source, start)
      if (close === undefined) break
      const expression = source.slice(start, close).trim().replace(/^(['"])([\s\S]*)\1$/, '$2')
      const name = names.get(expression)
      if (!name) continue
      value += source.slice(end, match.index) + `var(${name})`
      end = close + 1
    }
    if (end) declaration.value = value + source.slice(end)
  })
  return root.toString()
}

function findBindingEnd(source: string, start: number): number | undefined {
  let depth = 0
  let quote = ''
  for (let i = start; i < source.length; i++) {
    const char = source[i]!
    if (quote) {
      if (char === '\\') i++
      else if (char === quote) quote = ''
    } else if (char === '\'' || char === '"' || char === '`') quote = char
    else if (char === '(') depth++
    else if (char === ')' && depth-- === 0) return i
  }
  return undefined
}
