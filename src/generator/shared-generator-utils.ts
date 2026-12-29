/**
 * 生成器共享工具函数。
 */

import { logger } from '@/utils/index.js'

/**
 * 组件引用日志标签。
 */
export interface UsingComponentsLogLabels {
  /** 成功解析组件引用时使用的日志前缀 */
  debugLabel: string
  /** 解析组件引用失败时使用的日志前缀 */
  errorLabel: string
}

/**
 * 生成小程序 `usingComponents` 配置。
 *
 * 保持页面和组件生成器现有路径归一化行为：移除 `.vue` 后缀，
 * 并去掉以 `./` 开头的相对路径前缀。
 */
export function generateUsingComponents(
  components: Map<string, string>,
  labels: UsingComponentsLogLabels
): Record<string, string> {
  const usingComponents: Record<string, string> = {}

  components.forEach((importPath, name) => {
    try {
      // 简单的路径处理，实际的路径解析在编译器层面处理
      const componentPath = importPath.replace(/\.vue$/, '').replace(/^\.\//, '')
      usingComponents[kebabCase(name)] = componentPath
      logger.debug(`${labels.debugLabel}: ${name} -> ${componentPath}`)
    } catch (error) {
      logger.error(`${labels.errorLabel}: ${name} -> ${importPath}`, error as Error)
      usingComponents[kebabCase(name)] = importPath.replace(/\.vue$/, '')
    }
  })

  return usingComponents
}

/**
 * 移除 WXML 中由模板转换阶段残留的 `_ctx.` 前缀。
 */
export function removeCtxPrefixes(wxml: string): string {
  // 移除事件绑定中的 _ctx. 前缀
  wxml = wxml.replace(/bind:(\w+)="_ctx\.([^"]+)"/g, 'bind:$1="$2"')

  // 移除条件渲染中的 _ctx. 前缀
  wxml = wxml.replace(/wx:(if|elif)="{{_ctx\.([^}]+)}}"/g, 'wx:$1="{{$2}}"')

  // 移除属性绑定中的 _ctx. 前缀
  wxml = wxml.replace(/(\w+)="{{_ctx\.([^}]+)}}"/g, '$1="{{$2}}"')

  // 移除其他可能的 _ctx. 前缀
  wxml = wxml.replace(/_ctx\./g, '')

  return wxml
}

/**
 * 为 WXML 标签注入 .fmp-scope-* 作用域类名（兼容静态与动态 class，且不重复生成 class 属性）。
 */
export function addScopeAttributes(wxml: string, scopeId: string, _deep = true): string {
  // slot 和 block 是微信小程序的模板控制标签，不应添加 scoped 类名
  const excludedTags = new Set(['slot', 'block', 'template', 'wxs', 'import', 'include'])
  const scopeClass = `fmp-scope-${scopeId}`

  return wxml.replace(/<!--[\s\S]*?-->|<wxs\b(?:[^"'<>]|"[^"]*"|'[^']*')*?(?<!\/)>[\s\S]*?<\/wxs\s*>|{{(?:[^'"}]|"[^"]*"|'[^']*'|}(?!}))*}}|<(\w[\w-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*?)\s*(\/?)>/g, (match, tag, attrs, selfClosing) => {
    if (!tag || excludedTags.has(tag)) return match
    const tokens = attrs.match(/"[^"]*"|'[^']*'|[^\s"'=]+|=/g) ?? []
    if (tokens.some((token: string, index: number) => (token === 'data-fmp-inline' || token.startsWith('data-v-')) && tokens[index - 1] !== '=')) {
      const cleanedAttrs = attrs.replace(/\s+data-fmp-inline(?:=(?:"[^"]*"|'[^']*'))?/g, '')
      return `<${tag}${cleanedAttrs}${selfClosing ? ' /' : ''}>`
    }
    const classIndex = tokens.findIndex((token: string, index: number) => token === 'class' && tokens[index + 1] === '=')
    if (classIndex < 0) {
      attrs += ` class="${scopeClass}"`
    } else {
      attrs = attrs.replace(/"[^"]*"|'[^']*'|(?<![\w-])class=("[^"]*"|'[^']*')/g, (part: string, value?: string) => {
        if (value === undefined) return part
        const quote = value[0]!
        const inner = value.slice(1, -1).trim()
        if (new RegExp(`(?:^|\\s)${scopeClass}(?:\\s|$)`).test(inner)) return part
        return inner ? `class=${quote}${inner} ${scopeClass}${quote}` : `class=${quote}${scopeClass}${quote}`
      })
    }
    return `<${tag}${attrs}${selfClosing ? ' /' : ''}>`
  })
}

/**
 * 基于源文件名生成稳定的 scoped 样式 ID（与 StyleTransformer 统一采用 6 位哈希，避免后备分支长度失配）。
 */
export function generateScopeId(filename: string): string {
  let hash = 0
  for (let i = 0; i < filename.length; i++) {
    const char = filename.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash = hash & hash
  }
  return Math.abs(hash).toString(36).substring(0, 6)
}

/**
 * 将 PascalCase / camelCase 名称转换为 kebab-case。
 */
export function kebabCase(str: string): string {
  return str.replace(/([A-Z])/g, '-$1').toLowerCase().replace(/^-/, '')
}

/**
 * 检查 WXML 中是否使用了 WXS 辅助函数（wxsH.xxx 调用）。
 */
export function needsWxsHelpers(wxml: string): boolean {
  return /\bwxsH\./.test(wxml)
}

/**
 * 在 WXML 头部注入 WXS 辅助模块引用。
 * @param relativeWxsPath 相对于当前 WXML 文件的 helpers.wxs 路径
 */
export function injectWxsHelpersImport(wxml: string, relativeWxsPath: string): string {
  return `<wxs src="${relativeWxsPath}" module="wxsH" />\n${wxml}`
}

/**
 * 生成 WXS 辅助模块内容。
 *
 * WXS 是微信小程序的脚本语言，语法类似 ES5，不支持 ES6+。
 * 这个模块提供了 WXML 模板中可能用到的 JS 方法的 WXS 等价实现。
 */
export function generateWxsHelpersContent(): string {
  return `/**
 * WXS 辅助模块 - 由 Vue3 微信小程序编译器自动生成
 * 提供 WXML 模板中不支持的 JS 方法的 WXS 等价实现
 */

/**
 * Array.prototype.includes / String.prototype.includes 的 WXS 实现
 */
function includes(arr, val, fromIndex) {
  if (!arr) return false
  var start = typeof fromIndex === 'number' ? (fromIndex < 0 ? Math.max(0, arr.length + Math.floor(fromIndex)) : Math.floor(fromIndex)) : 0
  if (typeof arr === 'string') {
    return arr.indexOf(val, start) !== -1
  }
  for (var i = start; i < arr.length; i++) {
    if (arr[i] === val) return true
  }
  return false
}

/**
 * Array.prototype.indexOf / String.prototype.indexOf 的 WXS 实现
 */
function indexOf(arr, val, fromIndex) {
  if (!arr) return -1
  var start = typeof fromIndex === 'number' ? (fromIndex < 0 ? Math.max(0, arr.length + Math.floor(fromIndex)) : Math.floor(fromIndex)) : 0
  if (typeof arr === 'string') {
    return arr.indexOf(val, start)
  }
  for (var i = start; i < arr.length; i++) {
    if (arr[i] === val) return i
  }
  return -1
}

/**
 * Object.prototype.toString 的 WXS 实现
 */
function toString(val) {
  if (val === null || val === undefined) return ''
  return '' + val
}

/**
 * String.prototype.startsWith 的 WXS 实现
 */
function startsWith(str, prefix) {
  if (!str || !prefix) return false
  return str.indexOf(prefix) === 0
}

/**
 * String.prototype.endsWith 的 WXS 实现
 */
function endsWith(str, suffix) {
  if (!str || !suffix) return false
  var idx = str.length - suffix.length
  if (idx < 0) return false
  return str.indexOf(suffix) === idx
}

function slice(target, start, end) {
  if (!target) return ''
  if (typeof target === 'string' || typeof target.slice === 'function') {
    return end === undefined ? target.slice(start || 0) : target.slice(start || 0, end)
  }
  var len = target.length || 0
  var s = typeof start === 'number' ? Math.floor(start) : 0
  var e = end === undefined ? len : Math.floor(end)
  if (s < 0) s = Math.max(0, len + s)
  if (e < 0) e = Math.max(0, len + e)
  if (e > len) e = len
  var out = []
  for (var i = s; i < e; i++) out.push(target[i])
  return out
}

function join(arr, sep) {
  if (!arr || !arr.length) return ''
  var glue = sep === undefined ? ',' : '' + sep
  var out = ''
  for (var i = 0; i < arr.length; i++) {
    if (i > 0) out += glue
    var item = arr[i]
    if (item !== null && item !== undefined) out += item
  }
  return out
}

function isWsCode(code) {
  return code === 32 || (code >= 9 && code <= 13) || code === 160 || code === 65279
}

function trim(str) {
  if (str === null || str === undefined) return ''
  var s = '' + str
  var start = 0
  var end = s.length
  while (start < end && isWsCode(s.charCodeAt(start))) start++
  while (end > start && isWsCode(s.charCodeAt(end - 1))) end--
  return s.slice(start, end)
}

function range(count) {
  var values = []
  var n = typeof count === 'number' ? Math.floor(count) : parseInt(count, 10)
  if (!(n > 0)) return values
  for (var i = 1; i <= n; i++) values.push(i)
  return values
}

module.exports = {
  includes: includes,
  indexOf: indexOf,
  toString: toString,
  startsWith: startsWith,
  endsWith: endsWith,
  slice: slice,
  join: join,
  trim: trim,
  range: range
}
`
}
