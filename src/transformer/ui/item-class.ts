import { isTemplateComponentTag } from '@/parser/template-parser-utils.js'

export function applyUiItemClass(wxml: string, itemClass?: string): string {
  if (!itemClass || !wxml.trim() || /^<(?:wxs|template\s+name)\b/.test(wxml)) return wxml
  const open = wxml.match(/^<([\w-]+)((?:[^"'<>]|"[^"]*"|'[^']*')*?)\s*(\/?)>/)
  const tag = open?.[1]
  if (!open || !tag || tag === 'slot' || tag === 'template' || isTemplateComponentTag(tag)) {
    return `<view class="${itemClass}">${wxml}</view>`
  }
  const attrs = open[2]!
  const classAttr = /\sclass=(?:"([^"]*)"|'([^']*)')/
  const next = classAttr.test(attrs)
    ? attrs.replace(classAttr, (_, double: string | undefined, single: string | undefined) =>
      double !== undefined ? ` class="${itemClass} ${double}"` : ` class='${itemClass} ${single}'`)
    : attrs + ` class="${itemClass}"`
  return `<${tag}${next}${open[3] ? ' /' : ''}>` + wxml.slice(open[0].length)
}
