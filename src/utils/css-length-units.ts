const tokens = /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\((?:\\.|[^)\\])*\)|([+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?)(px|rem|em|vh|vw)\b(?!-)|([a-z_-][\w-]*)\(|[\w-]+|[()]/gi

export function convertCssLengthUnits(value: string, units: Readonly<Record<string, number>>): string {
  const functions: boolean[] = []
  let calcDepth = 0
  return value.replace(tokens, (token, amount?: string, unit?: string, name?: string) => {
    if (token === '(' || name) {
      const calc = name?.toLowerCase() === 'calc'
      functions.push(calc)
      if (calc) calcDepth++
    } else if (token === ')' && functions.pop()) {
      calcDepth--
    }
    if (!unit || !amount) return token
    const kind = unit.toLowerCase()
    if (kind === 'px' && unit !== 'px') return token
    const scale = units[kind]
    return scale === undefined || calcDepth && kind !== 'px' ? token :
      `${amount.startsWith('+') ? '+' : ''}${Number(amount) * scale}rpx`
  })
}
