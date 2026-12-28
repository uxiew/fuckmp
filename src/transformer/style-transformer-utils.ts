/**
 * StyleTransformer 纯字符串转换工具。
 */

import postcss from 'postcss'
import { convertCssLengthUnits } from '@/utils/css-length-units.js'

/**
 * 转换 CSS 长度单位为小程序 rpx 单位。
 */
export function transformStyleUnits(css: string, pxToRpx = true): string {
  const root = postcss.parse(css)
  const units = { ...(pxToRpx && { px: 2 }), em: 32, rem: 32, vh: 667 / 50, vw: 375 / 50 }
  root.walkDecls(decl => {
    decl.value = convertCssLengthUnits(decl.value, units)
  })
  root.walkAtRules(/^(?:media|container|supports)$/i, rule => {
    rule.params = convertCssLengthUnits(rule.params, units)
  })
  return root.toString()
}

/**
 * 为 CSS 选择器添加 scoped 属性。
 */
export function addScopedStyles(css: string, scopeId: string, preserveKeyframes = false): string {
  const scopeSelector = (selector: string) => selector.split(',')
    .map(sel => addScopeToSelector(sel.trim(), scopeId)).join(', ')
  if (preserveKeyframes) {
    const root = postcss.parse(css)
    root.walkRules(rule => {
      const parent = rule.parent
      if (parent?.type === 'atrule' && 'name' in parent && /^(?:-webkit-)?keyframes$/i.test(String(parent.name))) return
      rule.selector = scopeSelector(rule.selector)
    })
    return root.toString()
  }
  return css.replace(/([^{}]+){/g, (match, selector) => {
    if (/@font-face\s*$/i.test(selector)) return match
    return `${scopeSelector(selector)} {`
  })
}

/**
 * 将 scoped 标记追加到选择器末端，同时保留 `:nth-child(...)` 这类函数伪类的括号。
 */
function addScopeToSelector(selector: string, scopeId: string, deepAnchor = false): string {
  // 注释会跟在选择器前面。:host 是组件宿主，不能改成 [data-v]:host，否则满宽规则不会生效。
  const bare = selector.replace(/\/\*[\s\S]*?\*\//g, '').trim()
  if (bare === ':host' || bare === 'page' || /^:host(?:[.:#[(]|$)/.test(bare)) return selector
  const deep = selector.match(/^(.*?):deep\(([^()]*)\)(.*)$/)
  if (deep) {
    const [, ancestor, target, suffix] = deep
    const prefix = ancestor?.trim()
    return `${prefix ? addScopeToSelector(prefix, scopeId, true) : `.fmp-scope-${scopeId}`} ${target?.trim()}${suffix}`
  }
  const pseudoIndex = findTrailingPseudoSelectorIndex(selector)
  const scopeAttr = deepAnchor ? `.fmp-scope-${scopeId}` : `[data-v-${scopeId}]`

  if (pseudoIndex === -1) {
    return `${selector}${scopeAttr}`
  }

  return `${selector.slice(0, pseudoIndex)}${scopeAttr}${selector.slice(pseudoIndex)}`
}

function findTrailingPseudoSelectorIndex(selector: string): number {
  let depth = 0

  for (let i = selector.length - 1; i >= 0; i--) {
    const char = selector.charAt(i)

    if (char === ')') {
      depth += 1
      continue
    }

    if (char === '(') {
      depth -= 1
      continue
    }

    if (char === ':' && depth === 0) {
      let pseudoStart = i
      while (pseudoStart > 0 && selector.charAt(pseudoStart - 1) === ':') {
        pseudoStart -= 1
      }
      return pseudoStart
    }

    if (depth === 0 && /\s|>|\+|~/.test(char)) {
      break
    }
  }

  return -1
}

/**
 * 压缩 CSS 字符串。
 */
export function minifyCSS(css: string): string {
  return css
    // 移除注释
    .replace(/\/\*[\s\S]*?\*\//g, '')
    // 移除多余的空白
    .replace(/\s+/g, ' ')
    // 移除分号前的空格
    .replace(/\s*;\s*/g, ';')
    // 移除冒号前后的空格
    .replace(/\s*:\s*/g, ':')
    // 移除大括号前后的空格
    .replace(/\s*{\s*/g, '{')
    .replace(/\s*}\s*/g, '}')
    // 移除逗号后的空格
    .replace(/,\s*/g, ',')
    // 移除行首行尾空格
    .trim()
}

/**
 * 基于文件名生成稳定 scoped 样式 ID。
 */
export function generateStyleScopeId(filename: string): string {
  let hash = 0
  for (let i = 0; i < filename.length; i++) {
    const char = filename.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash = hash & hash
  }
  return Math.abs(hash).toString(36).substring(0, 6)
}

/**
 * 统计 CSS 规则数量。
 */
export function countStyleRules(css: string): number {
  const matches = css.match(/{[^}]*}/g)
  return matches ? matches.length : 0
}
