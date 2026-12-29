/**
 * 原生自定义组件宿主节点声明式样式降级工具。
 *
 * 微信小程序自定义组件在页面中保留独立的 `<n-*>` 宿主节点（除非开启破坏 DOM 结构的 virtualHost）。
 * 当父级是 `align-items: flex-start` 的纵向弹性容器（如 `<NSpace :vertical="true">`）时，
 * 仅靠组件内部 `.fmp-ui-button--block { width: 100% }` 无法撑开收缩的 `<n-button>` 宿主节点，
 * 而组件内部 `:host` 又无法按 prop 条件动态切换样式。
 *
 * 组件可在根 `<template>` 上通过：
 * - `fmp-host-style="display: block; width: 100%;"`（静态宿主 CSS）
 * - `:fmp-host-style="props.block ? 'display: block; width: 100%;' : ''"` 或 `fmp-host-style-expr="..."`（基于组件声明 props 的宿主样式表达式）
 * 在编译期将宿主布局样式静态折叠或降级至调用点 `<n-* style="...">`。
 */

import { parseExpression } from '@babel/parser'
import type { Node } from '@babel/types'
import { kebabCase } from '@/generator/shared-generator-utils.js'
import type { NativeHostStyleSpec, TransformContext, TransformProp } from '@/types/index.js'

type PropEvaluation =
  | { kind: 'static'; value: string | number | boolean | null | undefined }
  | { kind: 'expr'; code: string }

/**
 * 从 SFC `<template>` 块属性（及原始源码中的 `:fmp-host-style` 指令属性）提取原生自定义组件宿主样式声明。
 */
export function extractTemplateHostStyleSpec(
  templateAttrs: Record<string, string | true> | undefined,
  rawSfcSource?: string
): NativeHostStyleSpec | undefined {
  const dynamicAttr =
    templateAttrs?.['fmp-host-style-expr'] ??
    templateAttrs?.[':fmp-host-style'] ??
    templateAttrs?.['v-bind:fmp-host-style']
  if (typeof dynamicAttr === 'string' && dynamicAttr.trim()) {
    return { kind: 'expr', source: dynamicAttr.trim() }
  }

  if (rawSfcSource) {
    const openTemplate = /<template\b([^>]*)>/.exec(rawSfcSource)?.[1]
    const boundMatch = openTemplate
      ? /(?:^|\s)(?::|v-bind:)fmp-host-style\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(openTemplate)
      : null
    const boundExpr = (boundMatch?.[1] ?? boundMatch?.[2] ?? '').trim()
    if (boundExpr) return { kind: 'expr', source: boundExpr }
  }

  const staticCss = templateAttrs?.['fmp-host-style']
  if (typeof staticCss === 'string' && staticCss.trim()) {
    return { kind: 'static', css: staticCss.trim() }
  }

  return undefined
}

/**
 * 根据子组件 `nativeHostStyle` 与调用点归一化后的属性表，计算应写入 `<n-*>` 宿主节点的 `style` 属性值。
 */
export function resolveCallSiteHostStyle(
  targetContext: TransformContext,
  siteAttrs: ReadonlyMap<string, string | null>,
  toWxmlExpr: (attrValue: string) => string
): string | undefined {
  const spec = targetContext.nativeHostStyle
  if (!spec) return undefined
  if (spec.kind === 'static') return spec.css || undefined

  let ast: Node
  try {
    ast = parseExpression(spec.source)
  } catch {
    return undefined
  }

  const evaluated = evaluateHostStyleAst(ast, targetContext, siteAttrs, toWxmlExpr)
  if (!evaluated) return undefined

  if (evaluated.kind === 'static') {
    return evaluated.value === null || evaluated.value === undefined || evaluated.value === false || evaluated.value === ''
      ? undefined
      : String(evaluated.value)
  }

  return `{{${evaluated.code}}}`
}

/**
 * 将计算得到的宿主样式与调用点残留的 `style` 属性安全合并。
 */
export function mergeCallSiteHostStyle(hostStyle: string, existingStyle: string | null | undefined): string {
  if (!existingStyle) return hostStyle
  const sep = hostStyle.endsWith(';') ? '' : ';'
  const gap = !existingStyle.includes('{{') && !hostStyle.includes('{{') ? ' ' : ''
  return `${hostStyle}${sep}${gap}${existingStyle}`.trim()
}

function evaluateHostStyleAst(
  node: Node,
  targetContext: TransformContext,
  siteAttrs: ReadonlyMap<string, string | null>,
  toWxmlExpr: (attrValue: string) => string
): PropEvaluation | undefined {
  switch (node.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
      return { kind: 'static', value: node.value }

    case 'NullLiteral':
      return { kind: 'static', value: null }

    case 'Identifier': {
      const propName = targetContext.propAliases?.get(node.name) ?? node.name
      if (!Object.hasOwn(targetContext.props, propName)) return undefined
      return resolveCallerPropValue(propName, targetContext.props[propName], siteAttrs, toWxmlExpr)
    }

    case 'MemberExpression': {
      if (
        !node.computed &&
        node.object.type === 'Identifier' &&
        node.property.type === 'Identifier' &&
        (node.object.name === 'props' || targetContext.propNamespaces?.has(node.object.name)) &&
        Object.hasOwn(targetContext.props, node.property.name)
      ) {
        return resolveCallerPropValue(node.property.name, targetContext.props[node.property.name], siteAttrs, toWxmlExpr)
      }
      return undefined
    }

    case 'UnaryExpression': {
      if (node.operator !== '!') return undefined
      const arg = evaluateHostStyleAst(node.argument, targetContext, siteAttrs, toWxmlExpr)
      if (!arg) return undefined
      return arg.kind === 'static'
        ? { kind: 'static', value: !arg.value }
        : { kind: 'expr', code: `!(${arg.code})` }
    }

    case 'BinaryExpression': {
      if (node.left.type === 'PrivateName') return undefined
      const left = evaluateHostStyleAst(node.left, targetContext, siteAttrs, toWxmlExpr)
      const right = evaluateHostStyleAst(node.right, targetContext, siteAttrs, toWxmlExpr)
      if (!left || !right) return undefined
      if (left.kind === 'static' && right.kind === 'static') {
        return evaluateStaticBinary(node.operator, left.value, right.value)
      }
      return { kind: 'expr', code: `(${toExprCode(left)} ${node.operator} ${toExprCode(right)})` }
    }

    case 'LogicalExpression': {
      const left = evaluateHostStyleAst(node.left, targetContext, siteAttrs, toWxmlExpr)
      const right = evaluateHostStyleAst(node.right, targetContext, siteAttrs, toWxmlExpr)
      if (!left || !right) return undefined
      if (left.kind === 'static') {
        if (node.operator === '&&') return left.value ? right : left
        if (node.operator === '||') return left.value ? left : right
        return left.value !== null && left.value !== undefined ? left : right
      }
      const op = node.operator === '??' ? '||' : node.operator
      return { kind: 'expr', code: `(${toExprCode(left)} ${op} ${toExprCode(right)})` }
    }

    case 'ConditionalExpression': {
      const test = evaluateHostStyleAst(node.test, targetContext, siteAttrs, toWxmlExpr)
      if (!test) return undefined
      if (test.kind === 'static') {
        return evaluateHostStyleAst(test.value ? node.consequent : node.alternate, targetContext, siteAttrs, toWxmlExpr)
      }
      const consequent = evaluateHostStyleAst(node.consequent, targetContext, siteAttrs, toWxmlExpr)
      const alternate = evaluateHostStyleAst(node.alternate, targetContext, siteAttrs, toWxmlExpr)
      if (!consequent || !alternate) return undefined
      return {
        kind: 'expr',
        code: `${test.code} ? ${toExprCode(consequent)} : ${toExprCode(alternate)}`
      }
    }

    default:
      return undefined
  }
}

function resolveCallerPropValue(
  propName: string,
  propDef: TransformProp | undefined,
  siteAttrs: ReadonlyMap<string, string | null>,
  toWxmlExpr: (attrValue: string) => string
): PropEvaluation {
  const kebab = kebabCase(propName)
  const attrKey = siteAttrs.has(propName) ? propName : siteAttrs.has(kebab) ? kebab : undefined

  if (!attrKey) {
    const fallback =
      propDef && typeof propDef !== 'function' && propDef.default !== undefined
        ? (propDef.default as string | number | boolean | null)
        : isBooleanProp(propDef)
          ? false
          : undefined
    return { kind: 'static', value: fallback }
  }

  const raw = siteAttrs.get(attrKey) ?? null
  if (raw === null || raw === '') {
    return { kind: 'static', value: isBooleanProp(propDef) ? true : '' }
  }
  if (!raw.includes('{{')) {
    return { kind: 'static', value: raw }
  }

  const singleMoustache = /^\{\{([^{}]*)\}\}$/.exec(raw)
  if (singleMoustache) {
    const inner = singleMoustache[1]!.trim()
    if (inner === 'true') return { kind: 'static', value: true }
    if (inner === 'false') return { kind: 'static', value: false }
    if (inner === 'null') return { kind: 'static', value: null }
    if (/^-?\d+(?:\.\d+)?$/.test(inner)) return { kind: 'static', value: Number(inner) }
    try {
      const parsed = parseExpression(inner)
      if (parsed.type === 'StringLiteral') return { kind: 'static', value: parsed.value }
    } catch {
      // keep dynamic WXML expression below
    }
    return { kind: 'expr', code: `(${inner})` }
  }

  return { kind: 'expr', code: `(${toWxmlExpr(raw)})` }
}

function isBooleanProp(prop: TransformProp | undefined): boolean {
  if (!prop) return false
  if (prop === Boolean) return true
  if (typeof prop === 'function') return false
  return prop.type === Boolean || prop.type === 'Boolean' || prop.declaredModelType === Boolean
}

function toExprCode(val: PropEvaluation): string {
  if (val.kind === 'expr') return val.code
  if (typeof val.value === 'string') {
    return `'${val.value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
  }
  if (val.value === undefined || val.value === null) return 'null'
  return String(val.value)
}

function evaluateStaticBinary(
  op: string,
  left: string | number | boolean | null | undefined,
  right: string | number | boolean | null | undefined
): PropEvaluation | undefined {
  switch (op) {
    case '===':
    case '==':
      return { kind: 'static', value: left === right }
    case '!==':
    case '!=':
      return { kind: 'static', value: left !== right }
    case '+':
      return {
        kind: 'static',
        value: typeof left === 'string' || typeof right === 'string'
          ? `${left ?? ''}${right ?? ''}`
          : Number(left) + Number(right)
      }
    case '*':
      return { kind: 'static', value: Number(left) * Number(right) }
    default:
      return undefined
  }
}
