/**
 * 编译器 SFC 分段解析与转换管线。
 *
 * 主编译器只负责生命周期编排；script/template/style 三段转换的细节集中在这里，
 * 便于独立测试上下文合并、模板降级信息回填与样式选项透传。
 */

import { relative } from 'node:path'
import { mergeScriptTransformContext } from './compiler-context-utils.js'
import { collectTemplateSetupImports, templateImportSnapshot } from './compiler-template-setup-imports.js'
import {
  transformImportedStyleFiles,
  transformVueStyleBlocks,
  type CompilerStyleParserLike,
  type CompilerStylePipelineOptions,
  type CompilerStyleTransformerLike
} from './compiler-style-utils.js'
import type { ScriptParser, ScriptParseResult, TemplateParser } from '@/parser/index.js'
import type { VueTemplateElement } from '@/parser/vue-template-ast.js'
import { StaticTemplateLoweringError } from '@/transformer/vue-template-static-lowering.js'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import { validateEmittedExpose } from '@/parser/script-native-expose.js'
import type { ScriptTransformResult, ScriptTransformer, StyleTransformResult, TemplateTransformResult, TemplateTransformer } from '@/transformer/index.js'
import type { ParseResult, TransformContext } from '@/types/index.js'
import { collectUiBindings } from '@/transformer/ui/registry.js'
import { countStyleRules } from '@/transformer/style-transformer-utils.js'
import { registerSfcCssBindings } from '@/transformer/sfc-css-bindings.js'
import { WxsError, type WxsDeclaration } from '@/parser/wxs-declarations.js'
import { traverseAST } from '@/utils/index.js'
import { validateWxs, type NamedWxs } from './compiler-wxs.js'
import { collectInlineWxs, hasInlineSfc, reserveInlineWxsNames } from '@/transformer/sfc-inline.js'
import { analyzeDynamicComponents, dynamicComponentCalls, prepareDynamicComponentPlans } from './compiler-dynamic-components.js'
import { emitSetupModules } from './compiler-setup-modules.js'
import type { CompiledRuntimeRecord } from './compiler-runtime-utils.js'
import type { SkipSetupModuleImport } from '@/parser/script-setup-modules.js'
import { toKebabCase } from '@/transformer/vue-template-node-basic-utils.js'
import { prepareNativeTemplate } from './compiler-native-template.js'
import { cssModuleTemplateEdits, lowerCssModuleScript, prepareCssModules } from './compiler-css-modules.js'
import { remapSourceOffset } from './compiler-source-edits.js'
import { prepareGlobalProperties } from './compiler-global-properties.js'

/** 编译器脚本解析器所需的最小接口。 */
export type CompilerScriptParserLike = Pick<ScriptParser, 'parseScript'>

export async function parseSfcScript(
  parser: CompilerScriptParserLike, parsed: ParseResult, script: NonNullable<ParseResult['script']>,
  filename: string, inputRoot?: string, isPage?: boolean, skipSetupModuleImport?: SkipSetupModuleImport,
  templateImports?: ReadonlyMap<string, number>, trackSetupDependency?: (file: string, missing?: boolean) => void
): Promise<ScriptParseResult> {
  try {
    const result = trackSetupDependency
      ? await parser.parseScript(script.content, filename, inputRoot, isPage, skipSetupModuleImport, templateImports, trackSetupDependency)
      : templateImports?.size
      ? await parser.parseScript(script.content, filename, inputRoot, isPage, skipSetupModuleImport, templateImports)
      : skipSetupModuleImport
      ? await parser.parseScript(script.content, filename, inputRoot, isPage, skipSetupModuleImport)
      : await parser.parseScript(script.content, filename, inputRoot, isPage)
    if (!script.setup && result.wxsDeclarations?.length) {
      throw new WxsError(filename, result.wxsDeclarations[0]!.line, '.wxs 导入仅支持 <script setup>')
    }
    return result
  } catch (error) {
    if (!(error instanceof NativeFunctionCodegenError) || error.line === undefined) throw error
    const start = (parsed.descriptor.scriptSetup ?? parsed.descriptor.script)?.loc.start.line ?? 1
    if (error instanceof WxsError) throw new WxsError(filename, start + error.line - 1, error.detail.slice('WXS: '.length))
    throw new NativeFunctionCodegenError(start + error.line - 1, error.detail, filename, error)
  }
}

/** 编译器脚本转换器所需的最小接口。 */
export type CompilerScriptTransformerLike = Pick<ScriptTransformer, 'transformScript'>

/** 编译器模板解析器所需的最小接口。 */
export type CompilerTemplateParserLike = Pick<TemplateParser, 'parseTemplate'>

/** 编译器模板转换器所需的最小接口。 */
export type CompilerTemplateTransformerLike = Pick<TemplateTransformer, 'transformTemplate'>

/** SFC 分段转换所需依赖。 */
export interface CompilerTransformPipelineDependencies {
  /** 脚本解析器。 */
  scriptParser: CompilerScriptParserLike
  /** 脚本转换器。 */
  scriptTransformer: CompilerScriptTransformerLike
  /** 模板解析器。 */
  templateParser: CompilerTemplateParserLike
  /** 模板转换器。 */
  templateTransformer: CompilerTemplateTransformerLike
  /** 样式解析器。 */
  styleParser: CompilerStyleParserLike
  /** 样式转换器。 */
  styleTransformer: CompilerStyleTransformerLike
}

/** SFC 分段转换选项。 */
export type CompilerTransformPipelineOptions = CompilerStylePipelineOptions & {
  inputRoot?: string
  setupModuleTarget?: { outputSource: string; output: string; skipImport: SkipSetupModuleImport; independentRoot?: string | undefined }
  trackSetupDependency?: (file: string, missing?: boolean) => void
  prepareComponents?: (script: ScriptParseResult, context: TransformContext, caller: ParseResult,
    dynamicCalls: (name: string) => VueTemplateElement[]) => Promise<void>
  configuredComponentTags?: ReadonlySet<string>
  globalComponentTags?: ReadonlySet<string>
  compileWxs?: (declarations: NamedWxs[]) => Promise<string[]>
}

export function collectSfcWxs(parsed: ParseResult, script?: ScriptParseResult): WxsDeclaration[] {
  const start = (parsed.descriptor.scriptSetup ?? parsed.descriptor.script)?.loc.start.line ?? 1
  return [...(parsed.wxsDeclarations ?? []), ...(script?.wxsDeclarations ?? []).map(declaration => ({
    ...declaration, line: start + declaration.line - 1
  }))].sort((a, b) => a.line - b.line)
}

export function scriptBindingNames(script: ScriptParseResult): Set<string> {
  const bindings = new Set<string>()
  traverseAST(script.ast, {
    Program(path) {
      Object.keys(path.scope.bindings).forEach(name => bindings.add(name))
      path.stop()
    }
  })
  return bindings
}

/** SFC 分段转换结果。 */
export interface CompilerTransformPipelineResult {
  /** 脚本转换结果。 */
  script?: ScriptTransformResult
  /** 模板转换结果。 */
  template?: TemplateTransformResult
  /** 样式转换结果列表。 */
  styles: StyleTransformResult[]
  wxs?: string[]
  setupModule?: CompiledRuntimeRecord['setupModule']
  composableSources?: string[]
}

/**
 * 解析并转换 Vue SFC 的 script/template/style 分段。
 */
export async function parseAndTransformSfcSections(
  parseResult: ParseResult,
  context: TransformContext,
  dependencies: CompilerTransformPipelineDependencies,
  options: CompilerTransformPipelineOptions
): Promise<CompilerTransformPipelineResult> {
  const results: CompilerTransformPipelineResult = { styles: [] }
  context.sourcePath = relative(options.inputRoot ?? process.cwd(), options.setupModuleTarget?.outputSource ?? context.filename).replace(/\\/g, '/')
  const templateImports = collectTemplateSetupImports(parseResult, options.setupModuleTarget?.skipImport)
  const dynamic = analyzeDynamicComponents(parseResult)
  registerSfcCssBindings(context, parseResult.descriptor.cssVars ?? [])
  const cssModules = await prepareCssModules(parseResult, context, dependencies, options.sourcemap, options.inputRoot)
  let declarations = collectSfcWxs(parseResult)
  let bindings = new Set<string>()
  const globalProperties = await prepareGlobalProperties(parseResult, options.inputRoot ?? process.cwd(),
    dynamic.script ?? parseResult.script?.content ?? '', file => {
      options.trackSetupDependency?.(file)
      results.composableSources = [file]
    })

  if (parseResult.script) {
    const script = { ...parseResult.script, content: lowerCssModuleScript(parseResult,
      globalProperties.script, cssModules.modules) }
    const scriptParseResult = await parseSfcScript(dependencies.scriptParser, parseResult, script, context.filename,
      options.inputRoot, context.isPage, options.setupModuleTarget?.skipImport,
      new Map(Array.from(templateImports, ([name, read]) => [name, read.line])), options.trackSetupDependency)
    if (scriptParseResult.composableSources) {
      results.composableSources = [...(results.composableSources ?? []), ...scriptParseResult.composableSources]
    }
    if (scriptParseResult.setupModuleImports && options.setupModuleTarget) {
      const { outputSource, output, independentRoot } = options.setupModuleTarget
      const start = (parseResult.descriptor.scriptSetup ?? parseResult.descriptor.script)?.loc.start.line ?? 1
      results.setupModule = await emitSetupModules(scriptParseResult.setupModuleImports, context.filename, outputSource, output, start,
        independentRoot, options.trackSetupDependency, options.inputRoot)
    }
    if (templateImports.size) {
      const linked = new Set(scriptParseResult.setupModuleImports?.bindings.filter(binding =>
        binding.templateLine !== undefined).map(binding => binding.local))
      const initializers = scriptParseResult.setupInitializers ??= new Map()
      for (const [name, { line, paths }] of templateImports) {
        if (!results.setupModule || !linked.has(name)) {
          throw new NativeFunctionCodegenError(line,
            `原生模板无法链接导入值 ${name}；请在 <script setup> 中声明本地数据，再在模板中读取`, context.filename)
        }
        if (Object.hasOwn(Object.prototype, name)) {
          throw new NativeFunctionCodegenError(line, `原生模板不能用 ${name} 作为数据键；请给导入值换一个别名`, context.filename)
        }
        const value = `${results.setupModule.identifier}[${JSON.stringify(name)}]`
        initializers.set(name, { kind: 'deferred', expression: templateImportSnapshot(value, paths) })
      }
    }
    declarations = collectSfcWxs(parseResult, scriptParseResult)
    results.script = await dependencies.scriptTransformer.transformScript(
      scriptParseResult,
      context.filename,
      context.isPage
    )

    if (results.script.context) {
      mergeScriptTransformContext(context, results.script.context)
    }
    if (scriptParseResult.nativeProvides?.length) {
      context.readonlyProvideKeys = new Map(scriptParseResult.nativeProvides.map(spec => [spec.packetKey, spec.readonlyRef]))
    }
    const start = (parseResult.descriptor.scriptSetup ?? parseResult.descriptor.script)?.loc.start.line ?? 1
    const expose = scriptParseResult.macros?.get('defineExpose')?.[0]
    if (expose) validateEmittedExpose(context, start + Number.parseInt(expose.location, 10) - 1)
    for (const spec of scriptParseResult.nativeInjects ?? []) {
      for (const line of spec.valueWrites ?? []) {
        if (spec.fallbackOnly) (context.scriptWarnings ??= []).push({
          line, message: `注入键 ${JSON.stringify(spec.key)} 没有实时提供方；.value 写入无效`
        })
        else (context.injectedValueWrites ??= []).push({ key: spec.key, packetKey: spec.packetKey, line: start + line - 1 })
      }
    }
    const writes = scriptParseResult.nativeInjects?.flatMap(spec => (spec.fallbackOnly ? [] : spec.writes ?? []).map(write => ({
      ...write, line: start + write.line - 1, packetKey: spec.packetKey, variable: spec.variable
    })))
    if (writes?.length) context.injectedMemberWrites = writes
    await options.prepareComponents?.(scriptParseResult, context, parseResult, name => dynamicComponentCalls(dynamic.pending, name))
    if (declarations.length || hasInlineSfc(context) || cssModules.modules.size || parseResult.template?.content.includes('$style')) {
      bindings = scriptBindingNames(scriptParseResult)
    }
    const uiBindings = collectUiBindings(scriptParseResult.ast)
    if (uiBindings.size) {
      context.uiBindings = uiBindings
      if (options.inputRoot) context.uiInputRoot = options.inputRoot
    }
  }

  Object.assign(context.data, globalProperties.data)
  const wxs = validateWxs(declarations, context, bindings)
  if (wxs.length) context.templateWxsModules = new Set(wxs.map(({ name }) => name))
  if (parseResult.template) {
    const edits = [...cssModuleTemplateEdits(parseResult, cssModules.modules, bindings), ...globalProperties.templateEdits]
    const template = prepareNativeTemplate(parseResult, context, options.setupModuleTarget?.outputSource ?? context.filename,
      options.configuredComponentTags, options.globalComponentTags, edits)
    const remap = (offset: number) => remapSourceOffset(parseResult.template!.content, edits, offset)
    for (const entry of dynamic.pending) entry.offset = remap(entry.offset)
    prepareDynamicComponentPlans(dynamic.pending, new Map([...dynamic.events].map(([offset, event]) => [remap(offset), event])),
      context, options.configuredComponentTags)
    if (hasInlineSfc(context)) reserveInlineWxsNames(context, parseResult.template.content, bindings)
    const templateParseResult = await dependencies.templateParser.parseTemplate(
      template,
      context.filename
    )
    const localComponents = options.globalComponentTags && new Set([...context.components.keys()].map(toKebabCase))
    try {
      results.template = await dependencies.templateTransformer.transformTemplate(templateParseResult, context)
    } catch (error) {
      if (!(error instanceof StaticTemplateLoweringError)) throw error
      throw new NativeFunctionCodegenError((parseResult.descriptor.template?.loc.start.line ?? 1) + error.line - 1,
        error.message, context.filename, error)
    }
    if (options.globalComponentTags) {
      for (const name of context.components.keys()) {
        const tag = toKebabCase(name)
        if (options.globalComponentTags.has(tag) && !localComponents?.has(tag) && context.components.get(name) === './' + name) {
          context.components.delete(name)
          results.template.implicitComponentLines?.delete(name)
        }
      }
    }
    dynamic.pending.find(({ offset }) => !results.template?.loweredDynamicComponents?.has(offset))
      ?.fail('无法通过 Vue AST 生成原生分支')
    wxs.push(...collectInlineWxs(context))

    if (results.script?.context && context.templateUnsupported) {
      results.script.context.templateUnsupported = context.templateUnsupported
    }
  }

  const renderedRefs = new Set(results.template?.nativeTemplateRefs?.flatMap(ref => ref.names))
  for (const [name, { key, line }] of context.nativeTemplateRefBindings ?? []) {
    if (renderedRefs.has(name)) continue
    ;(context.scriptWarnings ??= []).push({
      ...(line !== undefined && { line }),
      message: key ? `useTemplateRef 降级: 没有可用的 ref="${key}"；${name}.value 保持 null，请使用静态模板 ref` :
        `useTemplateRef 降级: 仅支持一个静态字符串参数；${name}.value 保持 null，请使用 useTemplateRef('名称')`
    })
  }

  if (wxs.length) results.wxs = await options.compileWxs?.(wxs) ?? []
  results.styles.push(
    ...Array.from(results.template?.uiStyles ?? [], wxss => {
      const rules = countStyleRules(wxss)
      return { wxss, stats: { originalRules: rules, transformedRules: rules, removedRules: 0 } }
    }),
    ...(await transformVueStyleBlocks(parseResult.styles, context, dependencies, options, cssModules.styles)),
    ...(await transformImportedStyleFiles(context.styleImports, context, dependencies, options))
  )

  return results
}
