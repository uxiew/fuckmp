import { SFCParser, ScriptParser, TemplateParser, StyleParser } from '@/parser/index.js'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import type { VueTemplateElement } from '@/parser/vue-template-ast.js'
import { ScriptTransformer, TemplateTransformer, StyleTransformer } from '@/transformer/index.js'
import { refreshInjectionPackets } from './compiler-injection-packets.js'
import { refreshNativeAttrs } from './compiler-native-attrs.js'
import { extractTemplateHostStyleSpec } from './compiler-host-style.js'
import { collectDeepStyles, refreshDeepStyles } from './compiler-deep-styles.js'
import { CompilerWxs, validateWxs } from './compiler-wxs.js'
import { ComponentGenerator, PageGenerator, ConfigGenerator } from '@/generator/index.js'
import { createCompilerOptionsSummary, mergeCompilerOptions } from './compiler-options-utils.js'
import { ConfigManager } from './options.js'
import { createInitialTransformContext } from './transform-context.js'
import { collectCompiledRuntimeRecord, type AppRuntimeRecord, type CompiledRuntimeRecord } from './compiler-runtime-utils.js'
import {
  removeGeneratedOutputFiles,
  writeGeneratedOutputFiles
} from './compiler-output-utils.js'
import {
  collectSfcDiagnostics,
  compileFilesWithResult,
  createCompileError,
  createCompileResult,
  createMissingInputMessage,
  createMissingInputResult,
  InlineSfcError, ReadonlyInjectWriteError
} from './compiler-result-utils.js'
import { collectSfcWxs, parseAndTransformSfcSections, parseSfcScript, scriptBindingNames, type CompilerTransformPipelineResult } from './compiler-transform-pipeline.js'
import { performRuntimeInjection, refreshProjectOutputFiles, RuntimeInjectionError } from './compiler-project-output-utils.js'
import { removeFileFromCompilationState, resetCompilationState } from './compiler-state-utils.js'
import { generateTargetCode } from './compiler-generate-utils.js'
import { pruneMissingImplicitComponents } from './compiler-config-utils.js'
import { collectLocalComponents } from './compiler-local-components.js'
import { registerCrossPackageComponent, resolveCrossPackagePlaceholder, validateDefaultPlaceholderCycles } from './compiler-async-components.js'
import { nativeAsyncLoaders } from '@/parser/script-native-async-component.js'
import { isGenericSfc, registerSelfComponent } from './compiler-native-template.js'
import { configuredSubpackages, getIndependentRoot, isDeclaredPage } from '@/generator/config-generator-utils.js'
import { createSetupDependencyConsumer, recordFailedSetupConsumer, watchCompiler, type SetupDependencyConsumer } from './compiler-watch-utils.js'
import { resolveProjectConfig, type ResolvedProjectConfig } from '@/config/project-config.js'
import { RuntimeInjector } from './runtime-injector'
import { createHash } from 'node:crypto'
import { basename, dirname, resolve } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'
import type { FSWatcher } from 'chokidar'
import { PackageSfcResolver } from './package-sfc-resolver.js'
import { PackageSfcAssets } from './package-sfc-assets.js'
import { analyzeInlineSfc, checkComponentStringProps, inlineCallerIssue, inlineScriptIssue, nativeInlineDependencyIssue, type SfcCandidate } from './compiler-inline-sfc.js'
import { normalizeInlineSfcTag, registerInlineSfc, type InlineSfc } from '@/transformer/sfc-inline.js'
import { collectSlotFallbackNames } from '@/transformer/vue-template-slot-fallback.js'
import { registerNativeSfc } from '@/transformer/sfc-native-events.js'
import type { ScriptParseResult } from '@/parser/index.js'
import { composableImportOrigins } from '@/parser/script-setup-modules.js'
import type { CompilerOptions, CompileResult, ParseResult, TransformContext } from '@/types/index.js'
import { logger, scanVueFiles, isAppComponent, ensureDir, PathResolver, createPathResolver, readFile, isDirectory, canonicalPath, projectPath, projectRelativePath } from '@/utils/index.js'
import { FUCKMP_VERSION } from '@/version.js'
/**
 * 主编译器类
 */
export class Vue3MiniprogramCompiler {
  private projectConfig: ResolvedProjectConfig
  private runtimeInjector: RuntimeInjector
  private sfcParser: SFCParser
  private scriptParser: ScriptParser
  private templateParser: TemplateParser
  private styleParser: StyleParser
  private scriptTransformer: ScriptTransformer
  private templateTransformer: TemplateTransformer
  private styleTransformer: StyleTransformer
  private componentGenerator: ComponentGenerator
  private pageGenerator: PageGenerator
  private configGenerator: ConfigGenerator
  private pathResolver: PathResolver
  private packageResolver = new PackageSfcResolver()
  private wxs = new CompilerWxs()
  private packageCompilations = new Set<string>()
  private localComponents = new Set<string>()
  private inlineCandidates = new Map<string, SfcCandidate>()
  private failedSetupConsumers = new Map<string, SetupDependencyConsumer>()

  // 编译过程中收集的数据
  private sourceFiles: Map<string, string> = new Map()
  private compiledPages: Map<string, CompiledRuntimeRecord> = new Map()
  private compiledComponents: Map<string, CompiledRuntimeRecord> = new Map()
  private appConfig: AppRuntimeRecord = {}

  constructor(options: Partial<CompilerOptions> = {}) {
    this.projectConfig = resolveProjectConfig(options)
    const compilerOptions = this.projectConfig.compiler
    const projectRoot = compilerOptions.input
    this.pathResolver = createPathResolver(projectRoot)
    const pxToRpx = this.projectConfig.css.pxToRpx

    // 初始化运行时注入器
    this.runtimeInjector = new RuntimeInjector(compilerOptions)

    // 初始化解析器
    this.sfcParser = new SFCParser(compilerOptions)
    this.scriptParser = new ScriptParser(compilerOptions.mode === 'development')
    this.templateParser = new TemplateParser()
    this.styleParser = new StyleParser(pxToRpx)

    // 初始化转换器
    this.scriptTransformer = new ScriptTransformer()
    this.scriptTransformer.setPathResolver(projectRoot)
    this.templateTransformer = new TemplateTransformer()
    this.styleTransformer = new StyleTransformer(pxToRpx)

    // 初始化生成器
    const injectionOptions = compilerOptions.injection
    this.componentGenerator = new ComponentGenerator(injectionOptions)
    this.pageGenerator = new PageGenerator(injectionOptions)
    this.configGenerator = new ConfigGenerator(this.projectConfig)
  }
  async compileFile(filePath: string, warnings?: CompileResult['warnings']): Promise<void> {
    const previousPackages = this.packageCompilations.size
    await this.compileSourceFile(filePath, warnings, filePath, true)
    validateDefaultPlaceholderCycles(this.compiledComponents)
    const { input, output } = this.projectConfig.compiler
    await refreshDeepStyles(this.compiledPages, this.compiledComponents, input, output, this.pathResolver, this.projectConfig.loadedUserConfig, warnings)
    const changedAttrs = refreshNativeAttrs(this.compiledPages, this.compiledComponents, this.pathResolver, warnings, filePath)
    const needsSharedRuntime = await refreshInjectionPackets(this.compiledPages, this.compiledComponents, input, output, this.pathResolver, warnings, filePath, this.appConfig)
    await performRuntimeInjection({
      inputRoot: input,
      outputRoot: output,
      sourceFiles: this.sourceFiles,
      appConfig: this.appConfig,
      compiledPages: this.compiledPages,
      compiledComponents: this.compiledComponents,
      runtimeInjector: this.runtimeInjector,
      ...(!needsSharedRuntime && !changedAttrs && previousPackages === this.packageCompilations.size && { singleFile: filePath })
    })
  }

  private async compileSourceFile(
    filePath: string, warnings?: CompileResult['warnings'], outputSource = filePath, logNativeDiagnostic = false
  ): Promise<void> {
    const setupConsumer = createSetupDependencyConsumer(filePath)
    try {
      logger.info(`编译文件: ${filePath}`)

      // 读取文件内容
      const content = await readFile(filePath)

      // 收集源文件内容用于运行时分析
      this.sourceFiles.set(outputSource, content)

      // 解析 SFC
      const parseResult = await this.sfcParser.parseSFC(content, filePath)

      // 验证 SFC
      const validation = this.sfcParser.validateSFC(parseResult)
      if (!validation.valid) {
        throw new Error(`SFC 验证失败: ${validation.errors.join(', ')}`)
      }

      const hasScoped = parseResult.styles.some(style => style.scoped)
      const context = createInitialTransformContext(filePath, hasScoped)
      const hostStyleSpec = extractTemplateHostStyleSpec(parseResult.descriptor.template?.attrs, content)
      if (hostStyleSpec) context.nativeHostStyle = hostStyleSpec
      const { input, output } = this.projectConfig.compiler
      const userConfig = this.projectConfig.loadedUserConfig
      const route = projectRelativePath(input, outputSource).replace(/\\/g, '/').replace(/\.vue$/, '')
      const independentRoot = getIndependentRoot(route, this.configGenerator.projectApp)
      context.isPage = outputSource === filePath && !this.localComponents.has(canonicalPath(filePath)) && (context.isPage || isDeclaredPage(route, this.configGenerator.projectApp))

      const results = await this.wxs.trackConsumer(filePath, outputSource, dependencies =>
        this.parseAndTransform(parseResult, context, warnings, outputSource, dependencies, setupConsumer.track, independentRoot))
      pruneMissingImplicitComponents(results.template, context, input, this.projectConfig.userConfig)
      const scriptStart = (parseResult.descriptor.scriptSetup ?? parseResult.descriptor.script)?.loc.start.line ?? 1
      const templateStart = parseResult.descriptor.template?.loc.start.line ?? 1
      const diagnostics = collectSfcDiagnostics(context, results, templateStart, scriptStart)
      diagnostics.forEach(diagnostic => {
        warnings?.push({ file: filePath, ...diagnostic })
        logger.warn(`${filePath}${diagnostic.line === undefined ? '' : `:${diagnostic.line}`}: ${diagnostic.message}`)
      })

      const isApp = outputSource === filePath && isAppComponent(filePath)
      const generateResult = isApp ? { json: {} } : await this.generateCode(results, context)
      if ('wxml' in generateResult) {
        const isPackage = outputSource !== filePath
        const assets = new PackageSfcAssets(filePath, output, isPackage ? undefined : input)
        const destination = projectRelativePath(input, outputSource)
        generateResult.wxml = assets.rewriteWxml(generateResult.wxml, destination)
        if (results.wxs?.length) generateResult.wxml = results.wxs.join('\n') + '\n' + generateResult.wxml
        if (isPackage) generateResult.wxss = assets.rewriteWxss(generateResult.wxss, message => this.warnPackageAsset(filePath, message, warnings))
        await assets.write()
        await writeGeneratedOutputFiles({
          inputPath: outputSource, inputRoot: input, outputRoot: output, generateResult,
          ...(userConfig && { userConfig }), pathResolver: this.pathResolver, isPage: context.isPage,
          independent: independentRoot ? { root: independentRoot, file: filePath, template: parseResult.template?.content ?? '', line: templateStart } : undefined
        })
      }

      this.appConfig = collectCompiledRuntimeRecord({
        filePath: outputSource,
        context,
        generateResult, independentRoot, ...(results.setupModule && { setupModule: results.setupModule }),
        ...(results.composableSources && { composableSources: results.composableSources }),
        ...(results.template && { template: results.template }),
        deepStyles: collectDeepStyles(parseResult.descriptor.styles, results.styles.slice(results.template?.uiStyles?.size ?? 0)),
        ...('wxml' in generateResult && {
          renderedWxml: {
            content: generateResult.wxml,
            source: parseResult.template?.content ?? '',
            line: parseResult.descriptor.template?.loc.start.line ?? 1
          }
        }),
        ...(isApp && {
          appStyles: results.styles.map(style => style?.wxss).filter(Boolean).join('\n\n')
        }),
        currentAppConfig: this.appConfig,
        compiledPages: this.compiledPages,
        compiledComponents: this.compiledComponents
      })

      this.failedSetupConsumers.delete(outputSource)
      logger.success(`文件编译完成: ${filePath}`)
    } catch (error) {
      recordFailedSetupConsumer(this.failedSetupConsumers, outputSource, setupConsumer)
      if (logNativeDiagnostic || !(error instanceof NativeFunctionCodegenError)) {
        logger.error(`文件编译失败: ${filePath}`, error as Error)
      }
      throw error
    }
  }

  /**
   * 编译整个项目
   */
  async compile(): Promise<CompileResult> {
    const startTime = Date.now()
    const options = this.projectConfig.compiler
    configuredSubpackages(this.configGenerator.projectApp)
    logger.info('开始编译项目')
    logger.info(createCompilerOptionsSummary(options))

    const result = createCompileResult()

    try {
      if (!(await isDirectory(options.input))) {
        const message = createMissingInputMessage(options.input)
        logger.error(message)
        return createMissingInputResult(options.input, Date.now() - startTime)
      }

      this.resetCompilationState()

      const vueFiles = await scanVueFiles(options.input)
      this.localComponents = await collectLocalComponents(vueFiles, options.input, this.projectConfig.userConfig, this.pathResolver, this.configGenerator.projectApp)

      logger.info(`发现 ${vueFiles.length} 个 Vue 文件`)

      // 确保输出目录存在
      await ensureDir(options.output)

      // 编译每个文件
      await compileFilesWithResult(vueFiles, result, filePath => this.compileSourceFile(filePath, result.warnings))
      try {
        await this.refreshProjectOutputs(result.warnings)
      } catch (error) {
        if (!(error instanceof RuntimeInjectionError || error instanceof ReadonlyInjectWriteError || error instanceof InlineSfcError)) throw error
        result.errors.push(createCompileError(options.output, error))
        result.stats.duration = Date.now() - startTime
        logger.error('项目输出生成失败', error)
        return result
      }
      result.stats.duration = Date.now() - startTime

      logger.success(`项目编译完成! 成功: ${result.stats.success}, 失败: ${result.stats.failed}, 耗时: ${result.stats.duration}ms`)

      return result

    } catch (error) {
      logger.error('项目编译失败', error as Error)
      throw error
    }
  }

  /** 刷新依赖全局编译状态的项目级输出文件。 */
  async refreshProjectOutputs(warnings?: CompileResult['warnings']): Promise<void> {
    const options = this.projectConfig.compiler
    validateDefaultPlaceholderCycles(this.compiledComponents)
    await refreshDeepStyles(this.compiledPages, this.compiledComponents, options.input, options.output, this.pathResolver, this.projectConfig.loadedUserConfig, warnings)
    refreshNativeAttrs(this.compiledPages, this.compiledComponents, this.pathResolver, warnings)
    await refreshInjectionPackets(this.compiledPages, this.compiledComponents, options.input, options.output, this.pathResolver, warnings, undefined, this.appConfig)

    await refreshProjectOutputFiles({
      inputRoot: options.input,
      outputRoot: options.output,
      sourceFiles: this.sourceFiles,
      appConfig: this.appConfig,
      compiledPages: this.compiledPages,
      compiledComponents: this.compiledComponents,
      configGenerator: this.configGenerator,
      runtimeInjector: this.runtimeInjector,
      typescript: options.features.typescript
    })
  }

  /** 从增量编译状态中移除源文件并清理对应输出。 */
  async removeSourceFile(filePath: string): Promise<string[]> {
    const options = this.projectConfig.compiler
    const appFile = isAppComponent(filePath)

    const removal = removeFileFromCompilationState(
      this.sourceFiles, this.compiledPages, this.compiledComponents, this.appConfig, filePath, appFile
    )
    this.appConfig = removal.appConfig
    this.wxs.removeConsumer(filePath)
    this.failedSetupConsumers.delete(filePath)

    const removedFiles = removal.shouldRemoveGeneratedOutputs
      ? await removeGeneratedOutputFiles(filePath, options.input, options.output)
      : []

    await this.refreshProjectOutputs()

    return removedFiles
  }

  /**
   * 解析和转换
   */
  private async parseAndTransform(parseResult: ParseResult, context: TransformContext, warnings: CompileResult['warnings'] | undefined,
    outputSource: string, wxsDependencies: Set<string>, trackSetupDependency: (file: string, missing?: boolean) => void, independentRoot?: string) {
    const { input, output, optimization } = this.projectConfig.compiler
    const config = this.projectConfig.userConfig
    const key = projectRelativePath(input, outputSource).replace(/\\/g, '/').replace(/\.vue$/, '')
    const usingComponents = (context.isPage ? config.pages?.[key] : config.components?.[key])?.usingComponents
    return parseAndTransformSfcSections(
      parseResult,
      context,
      {
        scriptParser: this.scriptParser,
        scriptTransformer: this.scriptTransformer,
        templateParser: this.templateParser,
        templateTransformer: this.templateTransformer,
        styleParser: this.styleParser,
        styleTransformer: this.styleTransformer
      },
      {
        inputRoot: input,
        setupModuleTarget: { outputSource, output, independentRoot, skipImport: (source, name) => Boolean(this.packageResolver.resolve(source, name, context.filename)) },
        trackSetupDependency,
        ...(usingComponents && { configuredComponentTags: new Set(Object.keys(usingComponents)) }),
        ...(config.app?.usingComponents && { globalComponentTags: new Set(Object.keys(config.app.usingComponents)) }),
        minify: optimization.minify,
        sourcemap: optimization.sourcemap,
        prepareComponents: (script, context, caller, dynamicCalls) =>
          this.prepareComponents(script, context, caller, outputSource, dynamicCalls, warnings),
        compileWxs: declarations => this.wxs.compile(declarations, outputSource, input, output, this.pathResolver,
          !context.isPage && parseResult.descriptor.template?.attrs['fmp-mode'] === 'inline' ? undefined : context.methods,
          (file, line, message) => {
            warnings?.push({ file, line, message })
            logger.warn(`${file}:${line}: ${message}`)
          }, wxsDependencies, independentRoot)
      }
    )
  }
  private async prepareComponents(script: ScriptParseResult, context: TransformContext, caller: ParseResult, outputSource: string,
    dynamicCalls: (name: string) => VueTemplateElement[], warnings?: CompileResult['warnings']): Promise<void> {
    const importer = resolve(context.filename)
    for (const statement of script.ast.program.body) {
      if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type' || composableImportOrigins.has(statement)) continue
      const source = statement.source.value
      if (source === 'vue' || source === 'fuckmp/ui') continue
      for (const binding of statement.specifiers) {
        if (binding.type === 'ImportNamespaceSpecifier' || binding.type === 'ImportSpecifier' && binding.importKind === 'type') continue
        const imported = binding.type === 'ImportDefaultSpecifier' ? 'default'
          : binding.imported.type === 'Identifier' ? binding.imported.name : binding.imported.value
        const resolved = this.resolveSfcImport(source, imported, importer, outputSource !== context.filename)
        const loader = nativeAsyncLoaders.get(statement), importLine = ((caller.descriptor.scriptSetup ?? caller.descriptor.script)?.loc.start.line ?? 1) + (loader?.line ?? statement.loc?.start.line ?? 1) - 1
        const input = this.projectConfig.compiler.input
        const crossPackage = await registerCrossPackageComponent(context, input, outputSource, resolved, binding.local.name, importLine, this.configGenerator.projectApp, this.localComponents, loader !== undefined, !!loader?.placeholder, () => resolveCrossPackagePlaceholder(input, importer, importLine, loader?.placeholder, this.projectConfig.userConfig.crossPackagePlaceholder, path => this.resolveSfcImport(path, 'default', importer, false), async target => (await this.getInlineCandidate(target, false, warnings)).mode === 'inline'))
        if (!resolved) continue
        const { target, isPackage } = resolved
        if (target === importer && context.isPage) throw new InlineSfcError(importer, importLine, '页面不能作为原生组件引用自身；请提取为组件')
        const route = projectRelativePath(input, target).replace(/\\/g, '/').replace(/\.vue$/, '')
        if (!isPackage && isDeclaredPage(route, this.configGenerator.projectApp)) throw new InlineSfcError(importer, importLine, `已声明的页面 "${route}" 不能用作组件；请提取为独立组件`)
        if (target === importer) { registerSelfComponent(context, binding.local.name, outputSource, isGenericSfc(caller)); continue }
        const candidate = await this.getInlineCandidate(target, isPackage, warnings)
        const inlineIssue = candidate.definition ? inlineCallerIssue(caller, binding.local.name, candidate.definition, importLine,
          dynamicCalls(binding.local.name)) : candidate.issue
        const reportProp = (line: number, message: string) => {
          warnings?.push({ file: importer, message, line })
          logger.warn(`${importer}:${line}: ${message}`)
        }
        if (candidate.definition && !inlineIssue && !crossPackage) {
          checkComponentStringProps(caller, binding.local.name, candidate.definition.props, reportProp)
          registerInlineSfc(context, binding.local.name, candidate.definition)
          context.components.delete(binding.local.name)
          continue
        }
        if (candidate.mode === 'inline') {
          const { file, line, reason } = crossPackage ? { file: importer, line: importLine, reason: '跨分包引用需要原生组件；请移除 fmp-mode="inline"' } :
            inlineIssue ?? { file: target, line: 1, reason: 'requires a native Component' }
          throw new InlineSfcError(file, line, `<${binding.local.name}> cannot inline ${target}: ${reason}`)
        }
        if (!isPackage) {
          context.components.set(binding.local.name, target)
          registerNativeSfc(context, binding.local.name, target, candidate.emits ?? [], candidate.fallbackSlots, candidate.generic)
          continue
        }
        const identity = projectRelativePath(input, target).replace(/\\/g, '/')
        const key = createHash('sha256').update(identity).digest('hex').slice(0, 16)
        const name = basename(target, '.vue').replace(/[^\w-]/g, '-').toLowerCase()
        const virtual = resolve(input, '__fmp_packages', key + '-' + name + '.vue')
        context.components.set(binding.local.name, virtual)
        if (!this.packageCompilations.has(virtual)) {
          this.packageCompilations.add(virtual)
          try {
            await this.compileSourceFile(target, warnings, virtual)
          } catch (error) {
            this.packageCompilations.delete(virtual)
            throw error
          }
        }
        const compiled = this.compiledComponents.get(virtual)?.context
        if (compiled) checkComponentStringProps(caller, binding.local.name, new Map(Object.entries(compiled.props)), reportProp)
        registerNativeSfc(context, binding.local.name, target, compiled?.emits ?? [], candidate.fallbackSlots, candidate.generic)
      }
    }
  }
  private resolveSfcImport(source: string, imported: string, importer: string, packaged: boolean) {
    const packageTarget = this.packageResolver.resolve(source, imported, importer)
    if (!packageTarget && source.endsWith('.vue') && this.packageResolver.hasPackage(source, importer)) {
      throw new Error(`${importer}: package import "${source}" does not export Vue SFC binding "${imported}"`)
    }
    const localPath = !packageTarget && imported === 'default' && source.endsWith('.vue')
      ? source.startsWith('.') ? resolve(dirname(importer), source) : this.pathResolver.resolveAlias(source) : undefined
    const resolved = packageTarget ?? (localPath && existsSync(localPath) ? realpathSync(localPath) : undefined)
    const target = resolved ? projectPath(this.projectConfig.compiler.input, resolved) : undefined
    return target ? { target, isPackage: Boolean(packageTarget || packaged) } : undefined
  }

  private warnPackageAsset(file: string, message: string, warnings?: CompileResult['warnings']): void {
    warnings?.push({ file, message })
    logger.warn(`${file}: ${message}`)
  }

  private async getInlineCandidate(target: string, packaged: boolean, warnings?: CompileResult['warnings'], ancestors: readonly string[] = []): Promise<SfcCandidate> {
    if (ancestors.includes(target)) return { mode: undefined }
    const key = (packaged ? 'package:' : 'project:') + target
    const cached = this.inlineCandidates.get(key)
    if (cached) return cached
    const parsed = await this.sfcParser.parseSFC(await readFile(target), target)
    const directive = parsed.descriptor.template?.attrs['fmp-mode']
    const mode = typeof directive === 'string' ? directive : undefined
    let definition: InlineSfc | undefined
    let emits: readonly string[] | undefined
    const considerInline = mode === 'inline' || packaged && mode !== 'native'
    let issue = considerInline ? inlineScriptIssue(parsed) : nativeInlineDependencyIssue(parsed, mode)
    const { input: compilerInput, output: compilerOutput, optimization: compilerOpt } = this.projectConfig.compiler
    if (considerInline && !issue) {
      const ctx = Object.assign(createInitialTransformContext(target, false), { sourcePath: projectRelativePath(compilerInput, target).replace(/\\/g, '/') })
      const children = new Map<string, InlineSfc>()
      let script: ScriptParseResult | undefined
      if (parsed.script?.setup && !parsed.descriptor.script) {
        script = await parseSfcScript(this.scriptParser, parsed, parsed.script, target, compilerInput)
      }
      if (script) {
        for (const statement of script.ast.program.body) {
          if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue
          for (const binding of statement.specifiers) {
            if (binding.type === 'ImportSpecifier' && binding.importKind === 'type') continue
            const imported = binding.type === 'ImportDefaultSpecifier' ? 'default'
              : binding.type === 'ImportSpecifier' ? binding.imported.type === 'Identifier' ? binding.imported.name : binding.imported.value
                : ''
            const resolved = imported && this.resolveSfcImport(statement.source.value, imported, target, packaged)
            const nested = resolved && await this.getInlineCandidate(resolved.target, resolved.isPackage, warnings, [...ancestors, target])
            if (nested && nested.definition) children.set(normalizeInlineSfcTag(binding.local.name), nested.definition)
            else if (nested && nested.issue) issue ??= { ...nested.issue, reason: `import ${statement.source.value}: ${nested.issue.reason}` }
            else issue ??= { file: target, line: (parsed.descriptor.scriptSetup?.loc.start.line ?? 1) +
              (statement.loc?.start.line ?? 1) - 1, reason: `import ${statement.source.value} requires a native Component` }
          }
        }
      }
      if (script && !issue) {
        const { context } = await this.scriptTransformer.transformScript(script, target, false)
        if (context) {
          ctx.props = context.props
          if (context.propAliases) ctx.propAliases = context.propAliases
          if (context.propNamespaces) ctx.propNamespaces = context.propNamespaces
        }
      }
      if (!issue) definition = await analyzeInlineSfc(parsed, ctx, { styleParser: this.styleParser, styleTransformer: this.styleTransformer }, {
        minify: compilerOpt.minify,
        sourcemap: compilerOpt.sourcemap
      }, packaged, children, validateWxs(collectSfcWxs(parsed, script), ctx, script ? scriptBindingNames(script) : new Set()),
      (line, reason) => { issue = { file: target, line, reason }; return undefined })
      if (definition && packaged) {
        const assets = new PackageSfcAssets(target, compilerOutput)
        assets.rewriteInline(definition.root)
        definition.css = definition.css.map(css => assets.rewriteWxss(css, message => this.warnPackageAsset(target, message, warnings)))
        await assets.write()
      }
    }
    if (!packaged && !definition && parsed.script?.setup && /\bdefine(?:Emits|Model)\b/.test(parsed.script.content)) {
      const script = await parseSfcScript(this.scriptParser, parsed, parsed.script, target, compilerInput)
      emits = (await this.scriptTransformer.transformScript(script, target, false)).context?.emits
    }
    const fallbackSlots = collectSlotFallbackNames(parsed.descriptor.template?.ast, parsed.script?.setup ? parsed.script.content : undefined)
    const result = { mode, ...(definition && { definition }), ...(emits && { emits }), ...(issue && { issue }), fallbackSlots, generic: isGenericSfc(parsed) }
    this.inlineCandidates.set(key, result)
    return result
  }

  private async generateCode(results: CompilerTransformPipelineResult, context: TransformContext) {
    return await generateTargetCode(results, context, {
      pageGenerator: this.pageGenerator,
      componentGenerator: this.componentGenerator
    })
  }

  async watch(): Promise<FSWatcher> {
    const { input, output } = this.projectConfig.compiler
    configuredSubpackages(this.configGenerator.projectApp)
    this.localComponents = await collectLocalComponents(await scanVueFiles(input), input, this.projectConfig.userConfig, this.pathResolver, this.configGenerator.projectApp)
    return watchCompiler(input, output, this.wxs, {
      compileFile: (filePath, outputSource) => this.compileSourceFile(filePath, undefined, outputSource, true),
      refreshProjectOutputs: () => this.refreshProjectOutputs(),
      removeSourceFile: filePath => this.removeSourceFile(filePath),
      setupModuleRecords: () => [this.appConfig, ...this.compiledPages.values(), ...this.compiledComponents.values()],
      failedSetupConsumers: () => this.failedSetupConsumers,
      sourceFiles: () => this.sourceFiles
    })
  }
  /**
   * 获取编译器版本
   */
  getVersion(): string {
    return FUCKMP_VERSION
  }

  /**
   * 获取深度冻结的单一项目配置快照
   */
  getProjectConfig(): ResolvedProjectConfig {
    return this.projectConfig
  }

  /**
   * @deprecated 请使用 `getProjectConfig()` 读取只读配置快照
   */
  getConfigManager(): ConfigManager {
    return new ConfigManager(this.projectConfig.compiler)
  }

  /**
   * 更新配置
   */
  updateConfig(updates: Partial<CompilerOptions>): void {
    const mergedCompiler = mergeCompilerOptions(this.projectConfig.compiler, updates)
    this.projectConfig = resolveProjectConfig(mergedCompiler, {
      ...(this.projectConfig.loadedUserConfig && { preloadedUserConfig: this.projectConfig.loadedUserConfig }),
      ...(this.projectConfig.configPath && { preloadedConfigPath: this.projectConfig.configPath }),
      silent: true
    })
    this.configGenerator = new ConfigGenerator(this.projectConfig)
    if (updates.css?.pxToRpx !== undefined) {
      this.styleParser = new StyleParser(this.projectConfig.css.pxToRpx)
      this.styleTransformer = new StyleTransformer(this.projectConfig.css.pxToRpx)
      this.inlineCandidates.clear()
    }
  }

  /**
   * 清理输出目录
   */
  async clean(): Promise<void> {
    const options = this.projectConfig.compiler
    const { remove } = await import('@/utils/index.js')

    logger.info(`清理输出目录: ${options.output}`)
    await remove(options.output)
    logger.success('输出目录清理完成')
  }

  /** 重置当前编译器持有的项目级状态。 */
  private resetCompilationState(): void {
    this.packageResolver = new PackageSfcResolver()
    this.packageCompilations.clear()
    this.inlineCandidates.clear()
    this.wxs.clearConsumers()
    this.failedSetupConsumers.clear()
    this.appConfig = resetCompilationState(this.sourceFiles, this.compiledPages, this.compiledComponents)
  }
}
