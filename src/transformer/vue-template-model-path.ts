import { parseExpression } from '@babel/parser'
import type { Expression } from '@babel/types'
import type { TransformContext } from '@/types/index.js'

interface LoopIndex {
  alias: string
}

/** 非循环下标的动态键（`rows[idx]`、`byId[state.key]`），渲染时经 dataset 捕获 */
interface DynamicKey {
  expression: string
}

/** 编译期常量下标（`rows[0]`）；数组还是对象由运行时容器决定 */
export interface ConstantKey {
  constant: number
}

type ModelSegment = string | LoopIndex | DynamicKey | ConstantKey

/** 写回路径：字符串为属性名，数字为 dataset 槽位，ConstantKey 为字面量下标 */
export type IndexedModelSegment = string | number | ConstantKey

const unsafeKeys = ['__proto__', 'constructor', 'prototype']

function readKeyExpression(node: Expression): string | undefined {
  if (node.type === 'Identifier') return node.name
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier' &&
    node.object.type !== 'Super' && !unsafeKeys.includes(node.property.name)) {
    const object = readKeyExpression(node.object)
    return object && `${object}.${node.property.name}`
  }
  return undefined
}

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
  if (node.type !== 'MemberExpression' || node.object.type === 'Super') return undefined
  const base = readPath(node.object, loops)
  if (!base) return undefined
  const property = node.property
  if (!node.computed) return property.type === 'Identifier' ? [...base, property.name] : undefined
  if (property.type === 'NumericLiteral') {
    return Number.isInteger(property.value) && property.value >= 0 ? [...base, { constant: property.value }] : undefined
  }
  if (property.type === 'StringLiteral') return [...base, property.value]
  if (property.type === 'Identifier') {
    const loop = findAlias(property.name, loops)
    if (loop?.index.alias === property.name && loop.item !== property.name) {
      return loop.source?.length === base.length && loop.source.every((segment, i) => segment === base[i])
        ? [...base, loop.index]
        : [...base, { expression: property.name }]
    }
  }
  const expression = readKeyExpression(property as Expression)
  return expression ? [...base, { expression }] : undefined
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
  const segments: IndexedModelSegment[] = []
  let constant = false
  for (const segment of path) {
    if (typeof segment === 'string') {
      if ([...unsafeKeys, 'length'].includes(segment)) return undefined
      segments.push(segment)
    } else if ('constant' in segment) {
      constant = true
      segments.push(segment)
    } else if ('expression' in segment) {
      segments.push(indices.length)
      indices.push(segment.expression)
    } else {
      const current = findAlias(segment.alias, loops)
      if (current?.index !== segment || current.item === segment.alias) return undefined
      segments.push(indices.length)
      indices.push(segment.alias)
    }
  }
  return indices.length || constant ? { target: binding.type, segments, indices } : undefined
}

export function isLoopAlias(name: string, loops: readonly ModelLoop[]): boolean {
  return Boolean(findAlias(name, loops))
}
