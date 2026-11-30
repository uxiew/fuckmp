import { parseExpression } from '@babel/parser'
import type { Expression } from '@babel/types'
import type { TransformContext } from '@/types/index.js'

interface LoopIndex {
  alias: string
}

type ModelSegment = string | LoopIndex

export interface ModelLoop {
  item: string
  index: LoopIndex
  source?: ModelSegment[]
}

function findAlias(name: string, loops: readonly ModelLoop[]) {
  for (let i = loops.length - 1; i >= 0; i--) {
    const loop = loops[i]!
    if (loop.item === name || loop.index.alias === name) return loop
  }
  return undefined
}

function readPath(node: Expression, loops: readonly ModelLoop[]): ModelSegment[] | undefined {
  if (node.type === 'Identifier') {
    const loop = findAlias(node.name, loops)
    if (!loop) return [node.name]
    if (loop.item === node.name && loop.source) return [...loop.source, loop.index]
    return undefined
  }
  if (node.type !== 'MemberExpression' || node.object.type === 'Super' || node.property.type !== 'Identifier') return undefined
  const base = readPath(node.object, loops)
  if (!base) return undefined
  if (!node.computed) return [...base, node.property.name]
  const loop = findAlias(node.property.name, loops)
  if (loop?.index.alias === node.property.name && loop.item !== node.property.name &&
    loop.source?.length === base.length && loop.source.every((segment, i) => segment === base[i])) {
    return [...base, loop.index]
  }
  return undefined
}

function parsePath(expression: string, loops: readonly ModelLoop[]) {
  try {
    return readPath(parseExpression(expression), loops)
  } catch {
    return undefined
  }
}

export function createModelLoop(item: string, alias: string, source: string, loops: readonly ModelLoop[]): ModelLoop {
  const path = parsePath(source, loops)
  return { item, index: { alias }, ...(path && { source: path }) }
}

export function resolveIndexedModel(expression: string, loops: readonly ModelLoop[], context: TransformContext) {
  const path = parsePath(expression, loops)
  const root = path?.[0]
  if (!path || typeof root !== 'string' || loops.some(loop => loop.item === expression.trim())) return undefined
  const binding = context.reactiveVariables?.get(root)
  if (!binding || (binding.type !== 'ref' && binding.type !== 'reactive') || binding.shallowRef) return undefined
  const indices: string[] = []
  const segments: Array<string | number> = []
  for (const segment of path) {
    if (typeof segment === 'string') {
      if (['__proto__', 'constructor', 'prototype', 'length'].includes(segment)) return undefined
      segments.push(segment)
    } else {
      const current = findAlias(segment.alias, loops)
      if (current?.index !== segment || current.item === segment.alias) return undefined
      segments.push(indices.length)
      indices.push(segment.alias)
    }
  }
  return indices.length ? { target: binding.type, segments, indices } : undefined
}

export function isLoopAlias(name: string, loops: readonly ModelLoop[]): boolean {
  return Boolean(findAlias(name, loops))
}
