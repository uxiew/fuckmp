import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as t from '@babel/types'
import { DEFAULT_COMPILER_OPTIONS } from '@/compiler/options.js'
import {
  UserConfigManager,
  defineConfig,
  resolveProjectConfig
} from '@/config/user-config.js'
import { ConfigGenerator } from '@/generator/config-generator.js'
import { TemplateParser } from '@/parser/template-parser.js'
import { EnhancedTemplateTransformer } from '@/transformer/enhanced-template-transformer.js'
import {
  createLifecycleHandler,
  generateLifecycleCode,
  getSupportedHooks,
  validateLifecycleHook
} from '@/transformer/macro-handlers/lifecycle.js'
import {
  generateComputedCode,
  generateComputedUpdateCode,
  generateDataUpdateCode,
  generateReactiveDataCode,
  generateReactivitySetupCode,
  reactiveHandler,
  refHandler,
  type ReactiveVariable
} from '@/transformer/macro-handlers/reactivity.js'
import { StyleTransformer } from '@/transformer/style-transformer.js'
import type { TransformContext } from '@/types/index.js'
import { readFile } from '@/utils/file-utils.js'

function createTransformContext(isPage = true, filename = '/project/src/pages/index.vue'): TransformContext {
  return {
    filename,
    isPage,
    hasScoped: false,
    props: {},
    emits: [],
    expose: {},
    data: {},
    methods: {},
    computed: {},
    watch: {},
    lifecycle: {},
    imports: new Set(),
    components: new Map()
  }
}

describe('生命周期与响应式宏处理器', () => {
  it('覆盖 createLifecycleHandler、generateLifecycleCode、validateLifecycleHook 与 getSupportedHooks', () => {
    const pageCtx = createTransformContext(true)
    const onMountedHandler = createLifecycleHandler('onMounted')
    const hook = onMountedHandler(
      {
        type: 'CallExpression',
        arguments: [
          t.arrowFunctionExpression([], t.blockStatement([t.expressionStatement(t.identifier('initPage'))]))
        ]
      } as never,
      pageCtx
    )
    expect(hook).toMatchObject({
      name: 'onMounted',
      miniprogramHook: 'onReady',
      isPageHook: true
    })
    expect(pageCtx.lifecycle.onReady).toContain('initPage')

    expect(() =>
      onMountedHandler({ type: 'CallExpression', arguments: [] } as never, pageCtx)
    ).toThrow('onMounted 需要一个回调函数参数')

    const pageCode = generateLifecycleCode(
      {
        onReady: 'this.init()',
        onShareAppMessage: '__fmpHookResult = { title: "share" }'
      },
      true
    )
    expect(pageCode).toContain('onReady(options)')
    expect(pageCode).toContain('let __fmpHookResult;')
    expect(pageCode).toContain('return __fmpHookResult;')

    const compCode = generateLifecycleCode(
      {
        attached: 'this.setupComp()',
        detached: '   ',
        'pageLifetimes.show': 'this.onPageShow()'
      },
      false
    )
    expect(compCode).toContain('lifetimes: {')
    expect(compCode).toContain('attached()')
    expect(compCode).toContain('pageLifetimes: {')
    expect(compCode).toContain('show()')

    expect(validateLifecycleHook('onMounted', false)).toEqual({ valid: true })
    expect(validateLifecycleHook('onUnknownHook', true).valid).toBe(false)
    expect(validateLifecycleHook('onLoad', false)).toEqual({
      valid: false,
      message: '生命周期钩子 onLoad 只能在页面组件中使用'
    })

    expect(getSupportedHooks(true)).toContain('onLoad')
    expect(getSupportedHooks(false)).not.toContain('onLoad')
    expect(getSupportedHooks(false)).toContain('onMounted')
  })

  it('覆盖 refHandler、reactiveHandler 与响应式代码生成辅助函数', () => {
    const ctx = createTransformContext(true)

    const emptyRef = refHandler({ type: 'CallExpression', arguments: [] } as never, ctx) as ReactiveVariable
    expect(emptyRef.initialValue).toBeNull()

    const numRef = refHandler(
      { type: 'CallExpression', arguments: [t.numericLiteral(7)] } as never,
      ctx
    ) as ReactiveVariable
    expect(numRef).toMatchObject({ type: 'ref', initialValue: 7 })

    const emptyReactive = reactiveHandler(
      { type: 'CallExpression', arguments: [] } as never,
      ctx
    ) as ReactiveVariable
    expect(emptyReactive.initialValue).toEqual({})

    const objReactive = reactiveHandler(
      {
        type: 'CallExpression',
        arguments: [t.objectExpression([t.objectProperty(t.identifier('ok'), t.booleanLiteral(true))])]
      } as never,
      ctx
    ) as ReactiveVariable
    expect(objReactive).toMatchObject({ type: 'reactive', initialValue: { ok: true } })

    const vars = new Map<string, ReactiveVariable>([
      ['count', { name: 'count', type: 'ref', initialValue: 0 }],
      ['state', { name: 'state', type: 'reactive', initialValue: { ready: true } }]
    ])
    expect(generateComputedUpdateCode(vars)).toContain('没有计算属性需要更新')

    vars.set('doubleCount', {
      name: 'doubleCount',
      type: 'computed',
      initialValue: null,
      getter: 'return this.data.count * 2'
    })

    expect(generateReactiveDataCode(vars)).toContain('count: 0')
    expect(generateComputedCode(vars)).toContain('_computed_doubleCount()')
    expect(generateReactivitySetupCode(vars)).toContain("Object.defineProperty(this.data, 'doubleCount'")
    expect(generateDataUpdateCode(vars)).toContain('_update_count(value)')
    expect(generateDataUpdateCode(vars)).toContain('_update_state(key, value)')
    expect(generateComputedUpdateCode(vars)).toContain('doubleCount: this._computed_doubleCount()')
  })
})

describe('EnhancedTemplateTransformer / StyleTransformer / ConfigGenerator / UserConfigManager', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'fmp-macro-gen-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('覆盖 EnhancedTemplateTransformer 模板解析与组件收集', async () => {
    const parser = new TemplateParser()
    const transformer = new EnhancedTemplateTransformer()
    const ctx = createTransformContext(true)

    const parsed = await parser.parseTemplate(
      `<view class="box" :class="{ active: isActive }">
        <UserBadge :title="userName" @click="handleTap" />
        <a href="/pages/profile">Profile</a>
        <text v-if="ready">{{ greeting }}</text>
      </view>`
    )
    const result = await transformer.transformTemplate(parsed, ctx)
    expect(result.wxml).toContain('navigator')
    expect(result.wxml).toContain('url="/pages/profile"')
    expect(result.components.has('UserBadge')).toBe(true)
    expect(ctx.components.get('UserBadge')).toBe('./UserBadge')
  })

  it('覆盖 StyleTransformer 转换、校验、统计报告与复杂度评分', async () => {
    const transformer = new StyleTransformer(true)
    const pageCtx = createTransformContext(true, '/project/src/pages/home.vue')
    const compCtx = createTransformContext(false, '/project/src/components/card.vue')

    const pageRes = await transformer.transformStyle(
      {
        css: ':root { --brand: #18a058; } .card { width: 20px; min-height: 100vh; color: var(--brand); }',
        scoped: true,
        variables: [],
        selectors: ['.card'],
        mediaQueries: [],
        keyframes: []
      } as never,
      pageCtx,
      { scoped: true, minify: true, preserveKeyframes: true }
    )
    expect(pageRes.scopeId).toBeDefined()
    expect(pageRes.wxss).toContain('page')
    expect(pageRes.wxss).toContain('40rpx')
    expect(pageRes.wxss).toContain('100vh')
    expect(transformer.validateTransformResult(pageRes)).toEqual({ valid: true, errors: [] })
    expect(transformer.generateStatsReport(pageRes)).toContain('样式转换统计:')
    expect(transformer.getComplexityScore(pageRes)).toBeGreaterThan(5)

    const compRes = await transformer.transformStyle(
      {
        css: ':root { --fg: #333; } .inner { padding: 8px; }',
        scoped: false,
        variables: [],
        selectors: ['.inner'],
        mediaQueries: [],
        keyframes: []
      } as never,
      compCtx
    )
    expect(compRes.wxss).toContain(':host')

    const invalidCheck = transformer.validateTransformResult({
      wxss: '.broken { outline: none; clip-path: circle(50%);',
      stats: { originalRules: 1, transformedRules: 1, removedRules: 0 }
    })
    expect(invalidCheck.valid).toBe(false)
    expect(invalidCheck.errors).toContain('WXSS 大括号不匹配')
    expect(invalidCheck.errors).toContain('包含不支持的属性: clip-path')
    expect(invalidCheck.errors).toContain('包含不支持的属性: outline')
    expect(
      transformer.validateTransformResult({
        wxss: '   ',
        stats: { originalRules: 0, transformedRules: 0, removedRules: 0 }
      }).errors
    ).toContain('生成的 WXSS 为空')
  })

  it('覆盖 UserConfigManager、defineConfig 与 ConfigGenerator 三种构造路径和全部生成器', async () => {
    const cfg = defineConfig({
      app: { window: { navigationBarTitleText: '自定义标题' } },
      pageTitles: { index: '首页标题' },
      pages: { 'pages/index': { enablePullDownRefresh: true } },
      components: { 'components/card': { styleIsolation: 'shared' } },
      project: { projectname: 'demo-mp', description: 'demo desc' }
    })
    expect(cfg.pageTitles?.index).toBe('首页标题')

    const emptyMgr = new UserConfigManager()
    emptyMgr.loadConfig(tempDir)
    expect(emptyMgr.getLoadedConfig()).toBeUndefined()
    expect(emptyMgr.getDefaultConfigValues()).toBeDefined()

    const configFile = join(tempDir, 'fuckmp.config.json')
    await writeFile(configFile, JSON.stringify(cfg, null, 2))
    const loadedMgr = new UserConfigManager()
    loadedMgr.loadConfig(tempDir)
    expect(loadedMgr.getLoadedConfig()).toBeDefined()
    expect(loadedMgr.getConfig().project?.projectname).toBe('demo-mp')
    expect(loadedMgr.getAppConfig()?.window?.navigationBarTitleText).toBe('自定义标题')
    expect(loadedMgr.getPageConfig('pages/index')).toEqual({ enablePullDownRefresh: true })
    expect(loadedMgr.getPageConfig('pages/other')).toEqual({})
    expect(loadedMgr.getComponentConfig('components/card')).toEqual({ styleIsolation: 'shared' })
    expect(loadedMgr.getComponentConfig('components/other')).toEqual({})
    expect(loadedMgr.getPageTitles()).toEqual({ index: '首页标题' })
    expect(loadedMgr.getProjectConfig()?.projectname).toBe('demo-mp')

    const brokenDir = await mkdtemp(join(tmpdir(), 'fmp-broken-cfg-'))
    try {
      await writeFile(join(brokenDir, 'fuckmp.config.json'), '{not-valid-json')
      const brokenMgr = new UserConfigManager()
      brokenMgr.loadConfig(brokenDir)
      expect(brokenMgr.getConfig()).toEqual({})
    } finally {
      await rm(brokenDir, { recursive: true, force: true })
    }

    const outDir = join(tempDir, 'out')
    const compilerOptions = {
      ...DEFAULT_COMPILER_OPTIONS,
      input: tempDir,
      output: outDir,
      appId: 'touristappid'
    }

    // 路径 1：ResolvedProjectConfig；路径 2：CompilerOptions + UserConfigManager；路径 3：纯 CompilerOptions
    const resolved = resolveProjectConfig(compilerOptions, { cwd: tempDir, silent: true })
    const genFromResolved = new ConfigGenerator(resolved)
    const genFromLegacyMgr = new ConfigGenerator(compilerOptions, loadedMgr)
    const genFromOptions = new ConfigGenerator(compilerOptions)
    expect(genFromResolved.projectApp).toBeDefined()
    expect(genFromLegacyMgr.projectApp).toBeDefined()

    await genFromOptions.generateAppConfig(['pages/index'], outDir)
    await genFromOptions.generatePageConfig('pages/index', outDir)
    await genFromOptions.generateComponentConfig('components/card', outDir, { 'sub-item': './sub-item' })
    await genFromOptions.generateProjectConfig(outDir)
    await genFromOptions.generateSitemapConfig(outDir)
    await genFromOptions.generateTSConfig(outDir)

    expect(JSON.parse(await readFile(join(outDir, 'app.json'))).pages).toEqual(['pages/index'])
    expect(JSON.parse(await readFile(join(outDir, 'pages/index.json'))).navigationBarTitleText).toBe('首页标题')
    expect(JSON.parse(await readFile(join(outDir, 'components/card.json'))).component).toBe(true)
    expect(JSON.parse(await readFile(join(outDir, 'project.config.json'))).appid).toBe('touristappid')
    expect(JSON.parse(await readFile(join(outDir, 'sitemap.json'))).rules).toBeDefined()
    expect(JSON.parse(await readFile(join(outDir, 'tsconfig.json'))).compilerOptions).toBeDefined()

    expect(genFromOptions.validateConfig({ pages: ['pages/index'] }, 'app').valid).toBe(true)
    expect(genFromOptions.validateConfig({ pages: [] }, 'app').valid).toBe(false)
    expect(genFromOptions.validateConfig({}, 'page').valid).toBe(true)
    expect(genFromOptions.validateConfig({ component: true }, 'component').valid).toBe(true)
    expect(genFromOptions.validateConfig({ component: false }, 'component').valid).toBe(false)
  })
})
