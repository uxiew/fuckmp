import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'
import { parse } from '@babel/parser'
import type { NodePath } from '@babel/traverse'
import type { Node } from '@babel/types'
import { WxsError, type WxsDeclaration } from '@/parser/wxs-declarations.js'
import type { TransformContext } from '@/types/index.js'
import { canonicalPath, projectPath, projectRelativePath, traverseAST, type PathResolver } from '@/utils/index.js'

const portable = (path: string) => path.replace(/\\/g, '/')
const external = (path: string) => isAbsolute(path) || path === '..' || path.startsWith('../')
const link = (from: string, to: string) => {
  const path = portable(relative(dirname(from), to))
  return path.startsWith('.') ? path : './' + path
}

export type NamedWxs = WxsDeclaration & { name: string; file: string }
type WxsWarning = (file: string, line: number, message: string) => void

export function validateWxs(
  declarations: readonly WxsDeclaration[], context: TransformContext, bindings: ReadonlySet<string>
): NamedWxs[] {
  const file = context.filename
  const modules = new Set<string>()
  return declarations.map(declaration => {
    const { name, line } = declaration
    if (!name || !/^[A-Za-z_]\w*$/.test(name)) throw new WxsError(file, line, 'module 必须是有效的模块标识符')
    if (/^(?:wxsH$|fmpBindings|fmpInjection$|fmpWxmlLiterals|fmpAttrs|fmpUiSelection)/.test(name)) {
      throw new WxsError(file, line, `模块名 ${name} 是编译器保留名`)
    }
    if (modules.has(name)) throw new WxsError(file, line, `重复声明模块 ${name}`)
    if (bindings.has(name) || [context.props, context.data, context.computed, context.methods].some(table => Object.hasOwn(table, name))) {
      throw new WxsError(file, line, `模块名 ${name} 与脚本绑定冲突`)
    }
    modules.add(name)
    return { ...declaration, name, file }
  })
}

export class CompilerWxs {
  private readonly written = new Map<string, string>()
  private readonly consumers = new Map<string, { file: string; dependencies: Set<string> }>()

  async trackConsumer<T>(file: string, outputSource: string, compile: (dependencies: Set<string>) => Promise<T>): Promise<T> {
    const dependencies = new Set<string>()
    try {
      const result = await compile(dependencies)
      if (dependencies.size) this.consumers.set(outputSource, { file, dependencies })
      else this.removeConsumer(outputSource)
      return result
    } catch (error) {
      if (dependencies.size) {
        this.consumers.get(outputSource)?.dependencies.forEach(dependency => dependencies.add(dependency))
        this.consumers.set(outputSource, { file, dependencies })
      }
      throw error
    }
  }

  getConsumers(source: string) {
    const canonical = canonicalPath(source)
    return [...this.consumers].filter(([, { dependencies }]) =>
      dependencies.has(source) || [...dependencies].some(dependency => canonicalPath(dependency) === canonical))
  }

  removeConsumer(outputSource: string): void {
    this.consumers.delete(outputSource)
  }

  clearConsumers(): void {
    this.consumers.clear()
  }

  async removeSourceFile(file: string, input: string, output: string): Promise<void> {
    const path = portable(projectRelativePath(input, file))
    if (external(path) || path === 'helpers.wxs') return
    const target = resolve(output, path)
    await rm(target, { force: true })
    this.written.delete(target)
  }

  async compile(
    declarations: readonly NamedWxs[], outputSource: string,
    input: string, output: string, resolver: PathResolver, methods: Readonly<Record<string, unknown>> | undefined,
    warn: WxsWarning, dependencies: Set<string>, independentRoot?: string
  ): Promise<string[]> {
    const destination = resolve(output, projectRelativePath(input, outputSource))
    const root = realpathSync(input)
    const reportFile = (file: string) => projectPath(input, file)
    const reportWarn: WxsWarning = (file, line, message) => warn(reportFile(file), line, message)
    const files = new Map<string, string>()
    const content = new Map<string, string>()
    const pending = new Set<string>()
    const visit = async (file: string): Promise<string> => {
      const known = files.get(file)
      if (known) return known
      const path = portable(relative(root, file))
      const inProject = !external(path) && !path.split('/').includes('node_modules')
      const outputPath = inProject && (!independentRoot || path.startsWith(independentRoot + '/')) ? path :
        `${independentRoot ? independentRoot + '/__fmp_wxs' : '__fmp_packages/assets'}/${createHash('sha256').update(portable(file)).digest('hex').slice(0, 16)}-${basename(file).replace(/[^\w.-]/g, '-')}`
      const target = resolve(output, outputPath)
      pending.add(file)
      content.set(target, await rewrite(await readFile(file, 'utf8'), file, 1, target))
      pending.delete(file)
      files.set(file, target)
      return target
    }
    const resolveFile = (source: string, file: string, line: number) => {
      if (!/\.wxs$/i.test(source)) throw new WxsError(reportFile(file), line, `只能引用 .wxs 文件：${source}`)
      const candidates = [source.startsWith('/') ? resolve(input, '.' + source) : resolve(dirname(file), resolver.resolveAlias(source))]
      if (!/^[./]/.test(source)) {
        try { candidates.push(createRequire(file).resolve(source)) } catch {}
      }
      for (const path of candidates) {
        dependencies.add(path)
        try {
          if (/\.wxs$/i.test(path) && statSync(path).isFile()) {
            const source = realpathSync(path)
            dependencies.add(source)
            return source
          }
        } catch {}
      }
      throw new WxsError(reportFile(file), line, `找不到 WXS 文件：${source}`)
    }
    const rewrite = async (code: string, file: string, line: number, from: string, inline = false) => {
      const { dependencies, terminators } = inspectWxs(code, reportFile(file), line, methods, reportWarn)
      const replacements: { start: number; end: number; text: string }[] = []
      for (const { source, line, start, end } of dependencies) {
        const dependency = resolveFile(source, file, line)
        if (pending.has(dependency)) {
          const chain = [...pending]
          const cycle = [...chain.slice(chain.indexOf(dependency)), dependency]
          throw new WxsError(reportFile(file), line, `不支持循环 require：${cycle.map(path => portable(relative(root, path))).join(' → ')}`)
        }
        const target = await visit(dependency)
        const relativePath = link(from, target)
        if (/^\.\.?\//.test(source) && resolve(dirname(from), source) === target) continue
        const quote = code[start]
        const text = quote === "'" && !relativePath.includes("'") ? "'" + relativePath + "'" : JSON.stringify(relativePath)
        replacements.push({ start, end, text })
      }
      if (inline || replacements.length) {
        for (const end of terminators) replacements.push({ start: end, end, text: ';' })
      }
      return replacements.sort((a, b) => b.start - a.start).reduce(
        (text, patch) => text.slice(0, patch.start) + patch.text + text.slice(patch.end), code)
    }
    const tags: string[] = []
    for (const { name, line, source, code, bodyLine, file: filename } of declarations) {
      if (source) {
        const target = await visit(resolveFile(source, filename, line))
        const src = link(destination, target).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
        tags.push(`<wxs module="${name}" src="${src}" />`)
      } else {
        tags.push(`<wxs module="${name}">${await rewrite(code ?? '', filename, bodyLine, destination, true)}</wxs>`)
      }
    }
    for (const [target, code] of content) {
      if (this.written.get(target) === code) {
        try { if (statSync(target).isFile()) continue } catch {}
      }
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, code)
      this.written.set(target, code)
    }
    return tags
  }
}

function inspectWxs(code: string, file: string, firstLine: number, methods: Readonly<Record<string, unknown>> | undefined, warn: WxsWarning) {
  let ast: ReturnType<typeof parse>
  try {
    ast = parse(code, { sourceType: 'script' })
  } catch (error) {
    const loc = (error as { loc?: { line?: number } }).loc
    const message = error instanceof Error ? error.message.replace(/ \(\d+:\d+\)$/, '') : String(error)
    throw new WxsError(file, firstLine + (loc?.line ?? 1) - 1, `语法错误：${message}`)
  }
  const diagnostics = (node: Node, message: string) => new WxsError(file, firstLine + (node.loc?.start.line ?? 1) - 1, message)
  const dependencies: Array<{ source: string; line: number; start: number; end: number }> = []
  const terminators: number[] = []
  traverseAST(ast, {
    enter(path) {
      const node = path.node
      if (node.end != null && code[node.end - 1] !== ';' &&
        (/^(?:Directive|ExpressionStatement|ReturnStatement|ThrowStatement|BreakStatement|ContinueStatement|DebuggerStatement|DoWhileStatement)$/.test(node.type) ||
          node.type === 'VariableDeclaration' && !['init', 'left'].includes(String(path.key)))) {
        terminators.push(node.end)
      }
      if (node.type === 'ForInStatement') throw diagnostics(node, '不支持 for…in')
      if (node.type === 'RegExpLiteral') throw diagnostics(node, '不支持正则字面量，请使用 getRegExp()')
      if (node.type === 'NewExpression' && node.callee.type === 'Identifier' && node.callee.name === 'Date' &&
        !path.scope.getBinding('Date')) throw diagnostics(node, '不支持 new Date()，请使用 getDate()')
      if (node.type === 'TryStatement') throw diagnostics(node, '不支持 try/catch/finally，请改用条件检查或在逻辑层处理异常')
      if (/^(?:ArrowFunctionExpression|TemplateLiteral|Class\w+|(?:Object|Array)Pattern|RestElement|SpreadElement|AssignmentPattern|ForOfStatement|ObjectMethod|Optional\w+|AwaitExpression|YieldExpression|BigIntLiteral)$/.test(node.type) ||
        (node.type === 'VariableDeclaration' && node.kind !== 'var') ||
        ((node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') && (node.async || node.generator)) ||
        (node.type === 'ObjectProperty' && (node.shorthand || node.computed)) ||
        ((node.type === 'BinaryExpression' || node.type === 'AssignmentExpression' || node.type === 'LogicalExpression') && /^(?:\*\*|\?\?|&&=|\|\|=)/.test(node.operator))) {
        throw diagnostics(node, '不支持 ES6 或更新的语法，请使用 WXS 支持的语法')
      }
      if (node.type !== 'CallExpression') return
      const callee = node.callee
      if (callee.type === 'MemberExpression' && memberName(callee) === 'setStyle' && node.arguments[0]?.type === 'ObjectExpression') {
        for (const property of node.arguments[0].properties) {
          if (property.type !== 'ObjectProperty' || property.computed) continue
          const name = property.key.type === 'Identifier' ? property.key.name : property.key.type === 'StringLiteral' ? property.key.value : ''
          if (!/^[a-zA-Z0-9]+$/.test(name) || !/[A-Z]/.test(name)) continue
          const cssName = name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())
          const kebab = /^(?:-webkit-|-moz-|-ms-|-o-)/.test(cssName) ? cssName : cssName.replace(/^-/, '')
          warn(file, firstLine + (property.loc?.start.line ?? 1) - 1,
            `WXS: setStyle 样式键 ${name} 请使用连字符形式 '${kebab}'`)
        }
      }
      if (methods && callee.type === 'MemberExpression' && callee.object.type === 'Identifier' &&
        memberName(callee) === 'callMethod') {
        const scope = path.getFunctionParent()
        const receiver = readWxsLocal(path, callee.object.name, scope) ?? callee.object
        const binding = receiver.type === 'Identifier' ? path.scope.getBinding(receiver.name) : undefined
        const fn = binding?.scope.path.node
        if (receiver.type === 'Identifier' && (receiver.name === 'ownerInstance' && !binding || binding?.kind === 'param' &&
          (fn?.type === 'FunctionDeclaration' || fn?.type === 'FunctionExpression') && fn.params[1] === binding.identifier)) {
          const target = node.arguments[0]
          const method = target?.type === 'Identifier' ? readWxsLocal(path, target.name, scope) : target
          if (method?.type === 'StringLiteral' && !Object.hasOwn(methods, method.value)) {
            warn(file, firstLine + (node.loc?.start.line ?? 1) - 1, `WXS: callMethod 找不到逻辑层方法 ${JSON.stringify(method.value)}`)
          }
        }
      }
      if (callee.type !== 'Identifier' || callee.name !== 'require' || path.scope.getBinding('require')) return
      const argument = node.arguments[0]
      if (node.arguments.length !== 1 || argument?.type !== 'StringLiteral') throw diagnostics(node, 'require 需要一个静态 .wxs 路径')
      dependencies.push({
        source: argument.value, line: firstLine + (node.loc?.start.line ?? 1) - 1,
        start: argument.start!, end: argument.end!
      })
    }
  })
  return { dependencies, terminators }
}

function readWxsLocal(path: NodePath, name: string, fn: NodePath | null) {
  if (!fn) return undefined
  const binding = path.scope.getBinding(name)
  const declaration = binding?.path
  if (!binding?.constant || !declaration?.isVariableDeclarator() || declaration.parentPath?.parentPath?.node !==
      (fn.node.type === 'FunctionDeclaration' || fn.node.type === 'FunctionExpression' ? fn.node.body : undefined) ||
      (declaration.node.end ?? Infinity) >= (path.node.start ?? 0)) return undefined
  const init = declaration.node.init
  if (init?.type === 'Identifier' && declaration.scope.getBinding(init.name) !== path.scope.getBinding(init.name)) return undefined
  return init
}

function memberName({ property, computed }: Extract<Node, { type: 'MemberExpression' }>): string | undefined {
  return computed && property.type === 'StringLiteral' ? property.value
    : !computed && property.type === 'Identifier' ? property.name : undefined
}
