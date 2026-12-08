export type SourceEdit = { start: number; end: number; value: string }

export function applySourceEdits(source: string, edits: SourceEdit[]): string {
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start)) {
    const newlines = source.slice(start, end).match(/\r?\n/g)?.join('') ?? ''
    source = source.slice(0, start) + value + newlines + source.slice(end)
  }
  return source
}

export function remapSourceOffset(source: string, edits: readonly SourceEdit[], offset: number): number {
  return edits.reduce((adjusted, edit) => edit.end > offset ? adjusted : adjusted +
    edit.value.length + (source.slice(edit.start, edit.end).match(/\r?\n/g)?.join('').length ?? 0) - (edit.end - edit.start), offset)
}
