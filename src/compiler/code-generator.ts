/**
 * 代码生成器
 * 生成优化的运行时注入代码
 */

import type { Vue3FeatureUsage, RuntimeInjectionConfig } from './runtime-injector'
import type { BundleResult } from './runtime-bundler'
import { RuntimeInjectionGenerator } from './codegen/runtime-injection-generator'
import {
  generateCodeFileHeader,
  getRelativeRuntimePath
} from './codegen/code-generator-utils'
import { MiniProgramOptionsGenerator } from './codegen/mini-program-options-generator'
import { logger } from '@/utils/logger'
import {
  generateDefineExposeDegradeComment, generateDefineOptionsDegradeComment, generateDefineSlotsDegradeComment,
  generateProvideInjectDegradeComment, generateUnsupportedTemplateDegradeComment, generateUseIdCounterDeclaration,
  generateUseIdNativeComment, generateUseTemplateRefDegradeComment
} from '@/utils/index.js'
import type { TransformContext } from '@/types/index.js'
import type { TemplateTransformResult } from '@/transformer/index.js'
import type { CompiledRuntimeRecord } from './compiler-runtime-utils.js'
import { nativePropsKeysBinding } from '@/parser/script-native-props.js'
import { NATIVE_INJECT_PROPERTY } from '@/parser/script-provide-inject-utils.js'

interface NativeCodeSource extends Record<string, unknown> {
  context?: TransformContext
  template?: TemplateTransformResult
  setupModule?: CompiledRuntimeRecord['setupModule']
  independentRoot?: string
}

function linkSetupModule(source: NativeCodeSource | null | undefined, path: string, options: string): string {
  const module = source?.setupModule
  if (!module) return options
  return `((${module.identifier}) => (${options}))(require(${JSON.stringify(getRelativeRuntimePath(path, module.file))}))`
}

function generateDeclaredProps(context: TransformContext | undefined, options: string): string {
  if (!options.includes(nativePropsKeysBinding)) return ''
  const keys = Object.keys(context?.props ?? {}).filter(key => key !== NATIVE_INJECT_PROPERTY)
  return `const ${nativePropsKeysBinding} = ${JSON.stringify(keys)};\n`
}

function generateNativeComments(context: TransformContext | undefined, target: string): string {
  if (!context) return ''
  return generateDefineExposeDegradeComment(context.expose, target)
    + generateDefineOptionsDegradeComment(context.defineOptions ?? {}, target)
    + generateDefineSlotsDegradeComment(context.defineSlots ?? {}, target)
    + generateUseTemplateRefDegradeComment(context.templateRefs ?? {}, target)
    + generateUseIdNativeComment(context.useIds ?? {}, target)
    + generateProvideInjectDegradeComment(context.provideInject ?? {}, target)
    + generateUnsupportedTemplateDegradeComment(context.templateUnsupported ?? {}, target)
    + (context.scriptWarnings ?? []).map(({ message }) => `// ${message}\n`).join('')
}

/**
 * 代码生成选项
 */
export interface CodeGenerationOptions {
  /** 目标平台 */
  target: 'wechat' | 'alipay' | 'baidu' | 'toutiao'
  /** 是否生成源映射 */
  sourceMap: boolean
  /** 是否启用严格模式 */
  strict: boolean
  /** 自定义模板变量 */
  templateVars: Record<string, unknown>
  runtimeDirectory?: string
}

/**
 * 生成的代码文件
 */
export interface GeneratedFile {
  /** 文件路径 */
  path: string
  /** 文件内容 */
  content: string
  /** 文件类型 */
  type: 'js' | 'json' | 'wxml' | 'wxss'
  /** 是否为运行时文件 */
  isRuntime: boolean
}

/**
 * 代码生成器
 */
export class CodeGenerator {
  private config: RuntimeInjectionConfig
  private options: CodeGenerationOptions
  private runtimeInjectionGenerator: RuntimeInjectionGenerator
  private optionsGenerator = new MiniProgramOptionsGenerator()

  constructor(config: RuntimeInjectionConfig, options: Partial<CodeGenerationOptions> = {}) {
    this.config = config
    this.runtimeInjectionGenerator = new RuntimeInjectionGenerator(config)
    this.options = {
      target: 'wechat',
      sourceMap: false,
      strict: true,
      templateVars: {},
      ...options
    }
  }

  /**
   * 生成运行时注入文件
   */
  generateRuntimeInjection(bundleResult: BundleResult, featureUsage: Vue3FeatureUsage, hasNativeWatchers = false): GeneratedFile {
    logger.info('生成运行时注入文件...')

    const content = this.runtimeInjectionGenerator.generateRuntimeInjectionCode(
      bundleResult,
      featureUsage,
      generateCodeFileHeader(this.config, this.options),
      hasNativeWatchers
    )

    return {
      path: this.getRuntimePath(),
      content,
      type: 'js',
      isRuntime: true
    }
  }


  /**
   * 生成应用入口代码
   */
  generateAppCode(appData: NativeCodeSource | null | undefined): GeneratedFile {
    // 提取应用上下文（如果存在）
    const context = appData?.context
    const appOptions = linkSetupModule(appData, 'app', context ? this.optionsGenerator.generateAppOptions(context) : '{}')
    const hasNativeWatchers = Boolean(context?.nativeWatcherEntries)

    const content = `${generateCodeFileHeader(this.config, this.options)}

// 引入运行时
const { initVue3Runtime, createApp, initializeSetupVariables, __fmpComposition${hasNativeWatchers ? ', attachNativeWatchers' : ''} } = require('./${this.getRuntimePath()}');

// 应用选项
${generateNativeComments(context, '应用')}${generateDeclaredProps(context, appOptions)}const appOptions = ${appOptions};
${hasNativeWatchers ? 'attachNativeWatchers(appOptions);' : ''}

// 应用实例
App({
  ...(appOptions._reactiveVariables${hasNativeWatchers ? ' || appOptions._createWatcherEntries' : ''} || appOptions._fmpProvideKeys ? appOptions : {}),
  onLaunch(options) {
    try {
      // 初始化Vue3运行时（同步）
      initVue3Runtime({
        debug: ${this.config.runtimeConfig.debug},
        performance: ${this.config.runtimeConfig.performance}
      });

      // 创建应用实例
      const app = createApp(appOptions);
      if (appOptions._fmpProvideKeys && appOptions._fmpProvideKeys.length) {
        __fmpComposition.registerAppProvider(this);
      }
      initializeSetupVariables(this, appOptions._reactiveVariables);
      if (typeof this._updateComputed === 'function' && appOptions._fmpProvideKeys?.length) {
        this.__computedReady = true;
        this._updateComputed();
      }

      // 调用原始的onLaunch
      if (appOptions.onLaunch) {
        appOptions.onLaunch.call(this, options);
      }

      console.log('[Vue3App] 应用启动完成');
    } catch (error) {
      console.error('[Vue3App] 应用启动失败:', error);
    }
  },

  onError(error) {
    console.error('[Vue3App] 应用错误:', error);

    // 调用原始的onError
    if (appOptions.onError) {
      appOptions.onError.call(this, error);
    }
  }
});
`

    return {
      path: 'app.js',
      content,
      type: 'js',
      isRuntime: false
    }
  }

  /**
   * 生成页面代码
   */
  generatePageCode(pageData: NativeCodeSource, pagePath: string): GeneratedFile {
    // 提取上下文和小程序配置
    const context = pageData.context
    const templateResult = pageData.template
    const config = pageData.context ? null : pageData // 如果没有context，说明pageData就是配置

    // 生成页面选项对象
    const pageOptions = linkSetupModule(pageData, pagePath, this.optionsGenerator.generatePageOptions(context, config, templateResult))

    const content = `${generateCodeFileHeader(this.config, this.options)}

// 引入运行时
const { createPage, __fmpComposition } = require('${getRelativeRuntimePath(pagePath, this.getRuntimePath(pageData.independentRoot))}');

// 页面选项
${generateNativeComments(context, '页面')}${generateDeclaredProps(context, pageOptions)}const pageOptions = ${pageOptions};

// 创建页面
Page(createPage(pageOptions));
`

    return {
      path: `${pagePath}.js`,
      content,
      type: 'js',
      isRuntime: false
    }
  }

  /**
   * 生成组件代码
   */
  generateComponentCode(componentData: NativeCodeSource, componentPath: string): GeneratedFile {
    // 只提取上下文，不使用小程序配置
    const context = componentData.context
    const templateResult = componentData.template

    // 生成组件选项对象（不传递配置）
    const componentOptions = linkSetupModule(componentData, componentPath, this.optionsGenerator.generateComponentOptions(context, null, templateResult))

    const content = `${generateCodeFileHeader(this.config, this.options)}

// 引入运行时
const { createComponent, __fmpComposition } = require('${getRelativeRuntimePath(componentPath, this.getRuntimePath(componentData.independentRoot))}');

// 组件选项
${generateNativeComments(context, '组件')}${generateUseIdCounterDeclaration(context?.useIds ?? {})}${generateDeclaredProps(context, componentOptions)}const componentOptions = ${componentOptions};

// 创建组件
Component(createComponent(componentOptions));
`

    return {
      path: `${componentPath}.js`,
      content,
      type: 'js',
      isRuntime: false
    }
  }

  /**
   * 生成运行时配置文件
   */
  generateRuntimeConfig(featureUsage: Vue3FeatureUsage): GeneratedFile {
    const config = {
      version: this.config.runtimeVersion,
      target: this.options.target,
      features: featureUsage,
      options: {
        debug: this.config.runtimeConfig.debug,
        performance: this.config.runtimeConfig.performance,
        treeshaking: this.config.treeshaking,
        minify: this.config.minify
      }
    }

    return {
      path: 'runtime-config.json',
      content: JSON.stringify(config, null, 2),
      type: 'json',
      isRuntime: true
    }
  }

  /**
   * 生成所有文件
   */
  generateAllFiles(
    bundleResult: BundleResult,
    featureUsage: Vue3FeatureUsage,
    appConfig: NativeCodeSource | null | undefined,
    pages: ReadonlyMap<string, NativeCodeSource>,
    components: ReadonlyMap<string, NativeCodeSource>
  ): GeneratedFile[] {
    const files: GeneratedFile[] = []

    // 生成运行时注入文件
    const hasNativeWatchers = [appConfig, ...pages.values(), ...components.values()]
      .some(source => source?.context?.nativeWatcherEntries)
    const runtime = this.generateRuntimeInjection(bundleResult, featureUsage, hasNativeWatchers)
    const roots = new Set([...pages.values(), ...components.values()].map(record => record.independentRoot))
    files.push(runtime)
    for (const root of roots) {
      if (root) files.push({ ...runtime, path: this.getRuntimePath(root) })
    }

    // 生成运行时配置文件
    if (!this.options.runtimeDirectory) files.push(this.generateRuntimeConfig(featureUsage))

    // 生成应用文件
    if (!this.options.runtimeDirectory || appConfig) files.push(this.generateAppCode(appConfig))

    // 生成页面文件
    for (const [pagePath, pageConfig] of pages) {
      files.push(this.generatePageCode(pageConfig, pagePath))
    }

    // 生成组件文件
    for (const [componentPath, componentConfig] of components) {
      files.push(this.generateComponentCode(componentConfig, componentPath))
    }

    logger.info(`生成了 ${files.length} 个文件`)
    return files
  }

  private getRuntimePath(root?: string): string {
    return [root, this.options.runtimeDirectory, 'runtime-injection.js'].filter(Boolean).join('/')
  }
}
