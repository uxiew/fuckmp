export const ATTR_CLASS = 'fmp-attrs-class'
export const ATTR_STYLE = 'fmpAttrsStyle'
export const slotPresenceProperty = 'fmpSlotPresence'
export const nonFallthroughAttr = /^(?:wx:|fmp-|data-v-|data-arg\d+$|data-fmp-(?:inline|args|self|model-i\d+|ref-route|ref-marker|ref-index)$|bind:fmprefready$|mark:fmpSelf$|slot$|key$|is$)/

export function slotPresenceKey(name: string): string {
  return 's_' + Buffer.from(name).toString('hex')
}

export function nativeAttrProperty(name: string): string {
  return name === 'style' ? ATTR_STYLE : 'fmpAttrX' + encodeNativeAttrName(name)
}

export function encodeNativeAttrName(name: string): string {
  return Array.from(name, char => {
    const hex = char.codePointAt(0)!.toString(16)
    return hex.length > 2 ? 'u' + hex.padStart(6, '0') : hex.padStart(2, '0')
  }).join('')
}

export function isReadableNativeAttr(name: string): boolean {
  return /^(?:id|class|style|title|role|(?:aria|data)-[a-z0-9_-]+)$/.test(name)
}

export function isReadableTemplateAttr(name: string): boolean {
  return /^[^\s"'<>/=]+$/.test(name) &&
    !nonFallthroughAttr.test(name) &&
    !/^(?:ref(?:_key|_for)?$|on[^a-z]|(?:capture-)?(?:bind|catch):)/.test(name)
}
