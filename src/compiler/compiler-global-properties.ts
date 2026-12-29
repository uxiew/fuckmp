import { parse as parseSfc } from '@vue/compiler-sfc'
import { parseExpression } from '@babel/parser'
import type { Binding } from '@babel/traverse'
import * as t from '@babel/types'
import { resolve } from 'node:path'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import { getVueImportName } from '@/parser/script-binding-utils.js'
import { readStaticScriptValue, type StaticValue } from '@/parser/script-static-value.js'
import type { VueTemplateNode, VueTemplateExpression } from '@/parser/vue-template-ast.js'
import type { ParseResult } from '@/types/index.js'
import { parseScript, readFile, traverseAST } from '@/utils/index.js'
import { applySourceEdits, type SourceEdit } from './compiler-source-edits.js'

export async function prepareGlobalProperties(parsed: ParseResult, root: string, script: string,
  track?: (file: string, missing?: boolean) => void) {
  const app = resolve(root, 'app.vue')
  const isApp = resolve(parsed.filename) === app
  const values = new Map<string, StaticValue>()
  const edits: SourceEdit[] = []
  const templateEdits: SourceEdit[] = []
  const data: Record<string, StaticValue> = {}
  const scriptStart = (parsed.descriptor.scriptSetup ?? parsed.descriptor.script)?.loc.start.line ?? 1
  const hasRead = script.includes('globalProperties') || /\$[\w$]+/.test(parsed.template?.content ?? '')
  if (isApp) register(script, scriptStart, edits)
  else if (hasRead) {
    let source: string | undefined
    try { source = await readFile(app) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (source !== undefined) {
      track?.(app)
      const { descriptor } = parseSfc(source, { filename: app })
      const block = descriptor.scriptSetup ?? descriptor.script
      if (block) register(block.content, block.loc.start.line)
    }
  }

  if (script.includes('globalProperties')) lowerSetupReads()
  const template = parsed.descriptor.template
  if (values.size && template?.ast) {
    const locals = new Set<string>()
    if (script) traverseAST(parseScript(script), { Program(path) {
      Object.keys(path.scope.bindings).forEach(name => locals.add(name))
      path.stop()
    } })
    visit(template.ast, locals)
  }
  return { script: applySourceEdits(script, edits), templateEdits, data }

  function register(source: string, start: number, output?: SourceEdit[]) {
    if (!source.includes('globalProperties')) return
    const applications = new Map<Binding, number>()
    traverseAST(parseScript(source), {
      MemberExpression(path) {
        const node = path.node
        if (memberName(node) !== 'globalProperties' || !t.isMemberExpression(node.object) ||
          memberName(node.object) !== 'config' || !t.isIdentifier(node.object.object)) return
        const object = node.object.object
        const binding = path.scope.getBinding(object.name)
        const init = binding?.path.isVariableDeclarator() ? binding.path.node.init : undefined
        if (!t.isCallExpression(init) || !t.isIdentifier(init.callee) ||
          getVueImportName(binding?.path.scope.getBinding(init.callee.name)?.path) !== 'createApp') return
        const target = path.parentPath
        const assignment = target.parentPath
        const statement = assignment?.parentPath
        const key = target.isMemberExpression() ? memberName(target.node) : undefined
        const value = assignment?.isAssignmentExpression({ operator: '=' })
          ? readStaticScriptValue(assignment.node.right, true) : undefined
        if (!key || !/^\$[\w$]+$/.test(key) || value === undefined || !assignment?.isAssignmentExpression() ||
          assignment.node.left !== target.node || !statement?.isExpressionStatement() ||
          !statement.parentPath.isProgram() || values.has(key)) {
          throw new NativeFunctionCodegenError(start + (node.loc?.start.line ?? 1) - 1,
            '原生 app.config.globalProperties 只支持在 app.vue 顶层为每个 $ 属性赋一次静态数据；动态逻辑请改用 provide/inject 或导入本地函数', app)
        }
        values.set(key, value)
        applications.set(binding!, (applications.get(binding!) ?? 0) + 1)
        output?.push({ start: statement.node.start!, end: statement.node.end!, value: '' })
      }
    })
    for (const [binding, count] of applications) {
      const declaration = binding.path.parentPath
      if (binding.referencePaths.length !== count || !binding.constant ||
        !declaration?.isVariableDeclaration({ kind: 'const' }) || declaration.node.declarations.length !== 1 ||
        !declaration.parentPath.isProgram()) {
        throw new NativeFunctionCodegenError(start + (binding.path.node.loc?.start.line ?? 1) - 1,
          '原生 globalProperties 注册需要独立的顶层 const app，并且不能在此之外操作该 Vue app 实例', app)
      }
      output?.push({ start: declaration.node.start!, end: declaration.node.end!, value: '' })
    }
  }

  function lowerSetupReads() {
    traverseAST(parseScript(script), {
      MemberExpression(path) {
        const node = path.node
        const gp = node.object
        if (!t.isMemberExpression(gp) || memberName(gp) !== 'globalProperties' ||
          !t.isMemberExpression(gp.object) || memberName(gp.object) !== 'config' ||
          !t.isMemberExpression(gp.object.object) || memberName(gp.object.object) !== 'appContext') return
        const instance = unwrapExpression(gp.object.object.object)
        const binding = t.isIdentifier(instance) ? path.scope.getBinding(instance.name) : undefined
        const call = unwrapExpression(binding?.path.isVariableDeclarator() ? binding.path.node.init : instance)
        if (!t.isCallExpression(call) || !t.isIdentifier(call.callee) ||
          getVueImportName(path.scope.getBinding(call.callee.name)?.path) !== 'getCurrentInstance') return
        const key = memberName(node)
        const parent = path.parentPath
        if (!key || !values.has(key) || parent.isAssignmentExpression() && parent.node.left === node ||
          parent.isUpdateExpression() || parent.isUnaryExpression({ operator: 'delete' })) {
          throw new NativeFunctionCodegenError(scriptStart + (node.loc?.start.line ?? 1) - 1,
            '原生 globalProperties 仅支持读取 app.vue 已声明的静态属性', parsed.filename)
        }
        edits.push({ start: node.start!, end: node.end!, value: '(' + JSON.stringify(values.get(key)) + ')' })
        if (binding?.path.isVariableDeclarator() && binding.referencePaths.length === 1 &&
          binding.path.parentPath.isVariableDeclaration() && binding.path.parentPath.node.declarations.length === 1) {
          const declaration = binding.path.parentPath.node
          edits.push({ start: declaration.start!, end: declaration.end!, value: '' })
        }
        path.skip()
      }
    })
  }

  function visit(node: VueTemplateNode, locals: ReadonlySet<string>) {
    if (node.type === 5) inspect(node.content, locals)
    if (node.type !== 0 && node.type !== 1) return
    const scoped = new Set(locals)
    if (node.type === 1) {
      for (const prop of node.props) {
        if (prop.type !== 7 || prop.name !== 'for') continue
        inspect(prop.forParseResult?.source, locals)
        for (const alias of [prop.forParseResult?.value, prop.forParseResult?.key, prop.forParseResult?.index]) bind(alias, scoped)
      }
      for (const prop of node.props) {
        if (prop.type !== 7 || prop.name === 'for') continue
        if (prop.name === 'slot') { bind(prop.exp, scoped); continue }
        inspect(prop.exp, prop.name === 'if' ? locals : scoped)
      }
    }
    for (const child of node.children) visit(child, scoped)
  }

  function inspect(exp: VueTemplateExpression | undefined, locals: ReadonlySet<string>) {
    if (!exp) return
    let expression: t.Expression
    try { expression = parseExpression(exp.loc.source, { plugins: ['typescript'] }) } catch { return }
    const base = exp.loc.start.offset - template!.loc.start.offset
    traverseAST(t.file(t.program([t.expressionStatement(expression)])), {
      ReferencedIdentifier(path) {
        const { name, start, end } = path.node
        if (!values.has(name) || locals.has(name) || path.scope.hasBinding(name)) return
        let key = '__fmpGlobal' + Buffer.from(name).toString('hex')
        while (script.includes(key) || template!.content.includes(key)) key += '_'
        data[key] = values.get(name)!
        templateEdits.push({ start: base + start!, end: base + end!, value: key })
      }
    })
  }

  function bind(exp: VueTemplateExpression | undefined, locals: Set<string>) {
    if (!exp) return
    try {
      const expression = parseExpression(`(${exp.loc.source}) => 0`)
      if (t.isArrowFunctionExpression(expression)) {
        for (const param of expression.params) Object.keys(t.getBindingIdentifiers(param)).forEach(name => locals.add(name))
      }
    } catch { /* The template parser reports invalid bindings. */ }
  }
}

function unwrapExpression(node: t.Node | null | undefined): t.Node | null | undefined {
  while (
    t.isTSNonNullExpression(node) ||
    t.isTSAsExpression(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isTSTypeAssertion(node) ||
    t.isParenthesizedExpression(node)
  ) {
    node = node.expression
  }
  return node
}

function memberName(node: t.MemberExpression): string | undefined {
  return !node.computed && t.isIdentifier(node.property) ? node.property.name :
    t.isStringLiteral(node.property) ? node.property.value : undefined
}
