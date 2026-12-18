/**
 * 作用域插槽的编译期静态解析。
 *
 * 微信原生 slot 只能由调用方提供内容，不能把子组件数据传回调用方。调用方写
 * `<Card :row="current"><template #item="{ row }">{{ row.title }}</template></Card>` 时，
 * 只要子组件 `<slot name="item" :row="row">` 的值是字面量，或透传子组件 prop 且调用方已在组件标签上绑定该 prop，
 * 就能在编译期把 slot 参数替换成调用方作用域中的等价表达式；其余情况保留降级并输出明确警告。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parse as parseSfc } from '@vue/compiler-sfc'
import { parse as parseBabel, parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import { generateCode, traverseAST } from '@/utils/ast-utils.js'
import { recordUnsupportedTemplateFeatures } from '@/utils/unsupported-template-utils.js'
import type { TransformContext } from '@/types/index.js'
import type { VueTemplateDirective, VueTemplateElement, VueTemplateExpression, VueTemplateNode } from '@/parser/vue-template-ast.js'
import type { TemplateTransformResult } from './template-transformer.js'
import { nativeSfcSource } from './sfc-native-events.js'
import { isCustomComponentTag, toKebabCase } from './vue-template-node-basic-utils.js'

type SlotValue = { code: string } | { prop: string } | null

interface ChildSlotInfo {
  /** 插槽名 → 插槽属性名 → 静态来源；`*` 表示存在 `v-bind="obj"` 展开 */
  slots: Map<string, Map<string, SlotValue>>
  /** defineSlots 类型中声明的插槽名 */
  declared?: Set<string>
}

interface TemplateNodeLike {
  type: number
  tag?: string
  props?: Array<{ type: number; name: string; value?: { content: string }; arg?: unknown; exp?: unknown }>
  children?: unknown[]
}

const childCache = new Map<string, { mtimeMs: number; info: ChildSlotInfo | null }>()

const SLOT_HINT = '原生 slot 不能向调用方传值，仅支持子组件 <slot> 上的字面量或透传调用方已绑定的 prop'

function ancestors(dir: string): string[] {
  const list: string[] = []
  for (let current = dir; ; current = dirname(current)) {
    list.push(current)
    if (dirname(current) === current) return list
  }
}

function findVueFile(path: string): string | undefined {
  return [path, path + '.vue'].find(candidate => candidate.endsWith('.vue') && existsSync(candidate))
}

function resolveChildFile(source: string, filename: string): string | undefined {
  const base = dirname(filename)
  if (source.startsWith('.')) {
    const direct = findVueFile(resolve(base, source))
    if (direct) return direct
    const name = source.replace(/^\.\//, '')
    if (name.includes('/')) return undefined
    for (const dir of ancestors(base)) {
      const hit = findVueFile(join(dir, 'components', name))
      if (hit) return hit
    }
    return undefined
  }
  if (source.startsWith('@/')) {
    for (const dir of ancestors(base)) {
      const hit = findVueFile(join(dir, source.slice(2)))
      if (hit) return hit
    }
  }
  return undefined
}

function quoteLiteral(value: string): string | null {
  return /['\\\n\r]/.test(value) ? null : `'${value}'`
}

function memberKeys(type: t.Node | null | undefined): Set<string> | undefined {
  if (!t.isTSTypeLiteral(type)) return undefined
  const keys = new Set<string>()
  for (const member of type.members) {
    if ((t.isTSPropertySignature(member) || t.isTSMethodSignature(member)) && !member.computed) {
      if (t.isIdentifier(member.key)) keys.add(member.key.name)
      else if (t.isStringLiteral(member.key)) keys.add(member.key.value)
    }
  }
  return keys
}

function collectProps(call: t.CallExpression, props: Set<string>): void {
  memberKeys(call.typeParameters?.params[0])?.forEach(key => props.add(key))
  const [options] = call.arguments
  if (t.isObjectExpression(options)) {
    for (const property of options.properties) {
      if (t.isObjectProperty(property) && !property.computed && t.isIdentifier(property.key)) props.add(property.key.name)
    }
  } else if (t.isArrayExpression(options)) {
    for (const element of options.elements) if (t.isStringLiteral(element)) props.add(element.value)
  }
}

function classifySlotValue(code: string, props: ReadonlySet<string>): SlotValue {
  try {
    const expression = parseExpression(code, { plugins: ['typescript'] })
    if (t.isStringLiteral(expression)) {
      const quoted = quoteLiteral(expression.value)
      return quoted === null ? null : { code: quoted }
    }
    if (t.isNumericLiteral(expression) || t.isBooleanLiteral(expression) || t.isNullLiteral(expression)) return { code }
    if (t.isIdentifier(expression) && props.has(expression.name)) return { prop: expression.name }
  } catch {
    return null
  }
  return null
}

function collectSlots(node: TemplateNodeLike, props: ReadonlySet<string>, slots: ChildSlotInfo['slots']): void {
  if (node.type === 1 && node.tag === 'slot') {
    let name = 'default'
    const values = new Map<string, SlotValue>()
    for (const prop of node.props ?? []) {
      if (prop.type === 6) {
        if (prop.name === 'name') name = prop.value?.content ?? 'default'
        else values.set(prop.name, quoteLiteral(prop.value?.content ?? '') === null ? null : { code: quoteLiteral(prop.value?.content ?? '')! })
      } else if (prop.type === 7 && prop.name === 'bind') {
        const arg = prop.arg as { content?: string; isStatic?: boolean } | undefined
        const exp = prop.exp as { content?: string } | undefined
        if (!arg) values.set('*', null)
        else if (!arg.isStatic) values.set('*', null)
        else if (arg.content === 'name') name = '\0dynamic'
        else if (arg.content) values.set(arg.content, exp?.content ? classifySlotValue(exp.content, props) : null)
      }
    }
    if (!name.startsWith('\0')) slots.set(name, values)
  }
  for (const child of node.children ?? []) {
    if (child && typeof child === 'object' && 'type' in child) collectSlots(child as TemplateNodeLike, props, slots)
  }
}

function loadChildSlots(file: string): ChildSlotInfo | null {
  const { mtimeMs } = statSync(file)
  const cached = childCache.get(file)
  if (cached?.mtimeMs === mtimeMs) return cached.info
  let info: ChildSlotInfo | null = null
  try {
    const { descriptor } = parseSfc(readFileSync(file, 'utf8'), { filename: file })
    const props = new Set<string>()
    let declared: Set<string> | undefined
    const script = descriptor.scriptSetup?.content
    if (script) {
      traverseAST(parseBabel(script, { sourceType: 'module', plugins: ['typescript'] }), {
        CallExpression(path) {
          const callee = path.node.callee
          if (!t.isIdentifier(callee)) return
          if (callee.name === 'defineProps') collectProps(path.node, props)
          if (callee.name === 'defineSlots') declared = memberKeys(path.node.typeParameters?.params[0])
        }
      })
    }
    const slots: ChildSlotInfo['slots'] = new Map()
    if (descriptor.template?.ast) collectSlots(descriptor.template.ast as unknown as TemplateNodeLike, props, slots)
    info = { slots, ...(declared && { declared }) }
  } catch {
    info = null
  }
  childCache.set(file, { mtimeMs, info })
  return info
}

function findSlotDirective(node: VueTemplateElement): VueTemplateDirective | undefined {
  return node.props.find((prop): prop is VueTemplateDirective => prop.type === 7 && prop.name === 'slot')
}

function componentSource(tag: string, context: TransformContext): string | undefined {
  return context.components.get(tag) ??
    [...context.components].find(([name]) => toKebabCase(name) === toKebabCase(tag))?.[1]
}

function callerBinding(component: VueTemplateElement, key: string): string | null {
  const kebab = toKebabCase(key)
  for (const prop of component.props) {
    if (prop.type === 6 && (prop.name === key || prop.name === kebab)) return quoteLiteral(prop.value?.content ?? '')
    if (prop.type === 7 && prop.name === 'bind' && prop.arg?.type === 4 && prop.arg.isStatic &&
      (prop.arg.content === key || prop.arg.content === kebab) && prop.exp?.loc?.source) {
      return `(${prop.exp.loc.source})`
    }
  }
  return null
}

interface SlotScope {
  bindings: Map<string, string | null>
  objectName?: string
  resolveMember: (key: string) => string | null
  problems: Set<string>
}

type PendingEdit = () => void

function rewriteCode(code: string, scope: SlotScope, shadow: ReadonlySet<string>): string {
  const names = [...scope.bindings.keys(), ...(scope.objectName ? [scope.objectName] : [])].filter(name => !shadow.has(name))
  if (!names.some(name => new RegExp(`(^|[^\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(code))) return code
  let expression: t.Expression
  try {
    expression = parseExpression(code, { plugins: ['typescript'] })
  } catch {
    scope.problems.add(`表达式 "${code}" 无法静态改写`)
    return code
  }
  const file = t.file(t.program([t.expressionStatement(expression)]))
  traverseAST(file, {
    Identifier(path) {
      const name = path.node.name
      if (shadow.has(name) || !path.isReferencedIdentifier() || path.scope.hasBinding(name)) return
      if (name === scope.objectName) {
        const parent = path.parentPath
        const key = parent?.isMemberExpression() && parent.node.object === path.node
          ? parent.node.computed ? (t.isStringLiteral(parent.node.property) ? parent.node.property.value : undefined)
            : (t.isIdentifier(parent.node.property) ? parent.node.property.name : undefined)
          : undefined
        if (key !== undefined && parent) {
          const replacement = scope.resolveMember(key)
          if (replacement === null) scope.problems.add(`"${name}.${key}" 无法静态解析`)
          else {
            parent.replaceWith(parseExpression(replacement))
            parent.skip()
          }
        } else {
          scope.problems.add(`"${name}" 只能用点语法或字符串字面量键静态读取`)
        }
        return
      }
      if (!scope.bindings.has(name)) return
      const replacement = scope.bindings.get(name)
      if (replacement === null || replacement === undefined) {
        scope.problems.add(`"${name}" 无法静态解析`)
        return
      }
      if (t.isObjectProperty(path.parent) && path.parent.shorthand && path.parent.value === path.node) {
        path.parent.shorthand = false
      }
      path.replaceWith(parseExpression(replacement))
      path.skip()
    }
  })
  const statement = file.program.body[0]
  return t.isExpressionStatement(statement)
    ? generateCode(statement.expression, { comments: false, jsescOption: { quotes: 'single', minimal: true } }).code
    : code
}

function editExpression(exp: VueTemplateExpression | undefined, scope: SlotScope, shadow: ReadonlySet<string>, edits: PendingEdit[]): void {
  if (!exp) return
  const source = exp.type === 4 ? exp.content : exp.loc?.source
  if (!source) return
  const next = rewriteCode(source, scope, shadow)
  if (next === source) return
  edits.push(() => {
    if (exp.type === 4) exp.content = next
    exp.loc = { ...exp.loc, source: next }
  })
}

function aliasNames(expression: unknown): string[] {
  const content = (expression as { content?: string } | undefined)?.content
  return content ? content.match(/[A-Za-z_$][\w$]*/g) ?? [] : []
}

function editChildren(children: readonly unknown[], scope: SlotScope, shadow: ReadonlySet<string>, edits: PendingEdit[]): void {
  for (const raw of children) {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) continue
    const node = raw as { type: number } & Record<string, unknown>
    if (node.type === 5) {
      editExpression(node.content as VueTemplateExpression, scope, shadow, edits)
    } else if (node.type === 12) {
      editChildren([node.content], scope, shadow, edits)
    } else if (node.type === 8) {
      editChildren((node.children as unknown[]) ?? [], scope, shadow, edits)
    } else if (node.type === 1) {
      const element = node as unknown as VueTemplateElement
      for (const prop of element.props) {
        if (prop.type === 7 && prop.name !== 'slot') editExpression(prop.exp, scope, shadow, edits)
      }
      editChildren(element.children, scope, shadow, edits)
    } else if (node.type === 9) {
      for (const branch of (node.branches as Array<{ condition?: VueTemplateExpression; children: unknown[] }>) ?? []) {
        editExpression(branch.condition, scope, shadow, edits)
        editChildren(branch.children, scope, shadow, edits)
      }
    } else if (node.type === 11) {
      editExpression(node.source as VueTemplateExpression, scope, shadow, edits)
      const inner = new Set([...shadow, ...aliasNames(node.valueAlias), ...aliasNames(node.keyAlias), ...aliasNames(node.objectIndexAlias)])
      editChildren((node.children as unknown[]) ?? [], scope, inner, edits)
    }
  }
}

function resolveSlot(
  component: VueTemplateElement,
  directive: VueTemplateDirective,
  children: readonly unknown[],
  info: ChildSlotInfo | null,
  context: TransformContext,
  result: TemplateTransformResult
): boolean {
  const line = directive.loc?.start.line ?? component.loc?.start.line ?? 1
  const arg = directive.arg
  if (arg && !(arg.type === 4 && arg.isStatic)) {
    recordUnsupportedTemplateFeatures(context, 'scoped slots', 'dynamic slots')
    ;(result.slotWarnings ??= []).push({ line, message: `作用域插槽降级: <${component.tag}> 不支持动态插槽名` })
    return false
  }
  const slotName = arg?.type === 4 ? arg.content : 'default'
  const problems = new Set<string>()
  const values = info?.slots.get(slotName)
  if (directive === findSlotDirective(component) && slotName !== 'default') {
    problems.add('写在组件标签上的 v-slot 只能用于默认插槽，具名插槽请改用 <template #name>')
  }
  if (!info) problems.add(`无法读取 <${component.tag}> 的源码`)
  else if (info.declared && !info.declared.has(slotName)) problems.add(`defineSlots 未声明插槽 "${slotName}"`)
  else if (!values) problems.add(`子组件没有 <slot name="${slotName}">`)

  const resolveMember = (key: string): string | null => {
    if (!values || values.has('*')) return null
    const value = values.get(key)
    if (!value) return null
    return 'code' in value ? value.code : callerBinding(component, value.prop)
  }
  const scope: SlotScope = { bindings: new Map(), resolveMember, problems }
  try {
    const params = directive.exp?.type === 4 ? directive.exp.content : directive.exp?.loc?.source ?? ''
    const pattern = parseExpression(`(${params}) => 0`, { plugins: ['typescript'] })
    const param = t.isArrowFunctionExpression(pattern) ? pattern.params[0] : undefined
    if (t.isIdentifier(param)) {
      scope.objectName = param.name
    } else if (t.isObjectPattern(param)) {
      for (const property of param.properties) {
        if (!t.isObjectProperty(property) || property.computed) {
          problems.add('不支持 rest 或计算属性形式的 slot 参数')
          continue
        }
        const key = t.isIdentifier(property.key) ? property.key.name : t.isStringLiteral(property.key) ? property.key.value : undefined
        const local = t.isAssignmentPattern(property.value) ? property.value.left : property.value
        if (key === undefined || !t.isIdentifier(local)) {
          problems.add('不支持嵌套解构的 slot 参数')
          continue
        }
        const fallback = t.isAssignmentPattern(property.value)
          ? `(${generateCode(property.value.right, { comments: false, jsescOption: { quotes: 'single', minimal: true } }).code})`
          : null
        scope.bindings.set(local.name, resolveMember(key) ?? fallback)
      }
    } else {
      problems.add('不支持的 slot 参数形式')
    }
  } catch {
    problems.add('slot 参数无法解析')
  }

  const edits: PendingEdit[] = []
  if (!problems.size) editChildren(children, scope, new Set(), edits)
  if (problems.size) {
    recordUnsupportedTemplateFeatures(context, 'scoped slots')
    ;(result.slotWarnings ??= []).push({
      line,
      message: `作用域插槽降级: <${component.tag}> 的插槽 "${slotName}"：${[...problems].join('；')}（${SLOT_HINT}）`
    })
    return false
  }
  edits.forEach(edit => edit())
  directive.exp = undefined
  return true
}

/**
 * 在渲染组件标签前解析其作用域插槽；成功时清除 slot 参数，使后续按普通（具名）slot 输出。
 */
export function resolveScopedSlots(node: VueTemplateElement, context: TransformContext, result: TemplateTransformResult, inlineFile?: string): void {
  if (!isCustomComponentTag(node.tag)) return
  const own = findSlotDirective(node)
  const templates = node.children.filter((child): child is VueTemplateElement =>
    child.type === 1 && child.tag === 'template' && Boolean(findSlotDirective(child)?.exp))
  if (!own?.exp && !templates.length) return
  const source = componentSource(node.tag, context)
  const file = inlineFile ?? nativeSfcSource(context, node.tag) ?? (source ? resolveChildFile(source, context.filename) : undefined)
  const info = file ? loadChildSlots(file) : null
  const scoped = new Set<VueTemplateNode>(templates)
  if (own?.exp) {
    const rest = node.children.filter(child => !scoped.has(child))
    if (!resolveSlot(node, own, rest, info, context, result)) {
      node.children = node.children.filter(child => scoped.has(child))
    }
  }
  const dropped = new Set<VueTemplateNode>()
  for (const template of templates) {
    if (!resolveSlot(node, findSlotDirective(template)!, template.children, info, context, result)) dropped.add(template)
  }
  if (dropped.size) node.children = node.children.filter(child => !dropped.has(child))
}
