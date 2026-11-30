export const ATTR_CLASS = 'fmp-attrs-class'
export const ATTR_STYLE = 'fmpAttrsStyle'

export function nativeAttrProperty(name: string): string {
  return name === 'style' ? ATTR_STYLE : 'fmpAttrX' + encodeNativeAttrName(name)
}

export function encodeNativeAttrName(name: string): string {
  return Array.from(name, char => char.codePointAt(0)!.toString(16)).join('')
}

export function isReadableNativeAttr(name: string): boolean {
  return /^(?:id|class|style|title|role|(?:aria|data)-[a-z0-9_-]+)$/.test(name)
}
