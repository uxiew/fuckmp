/**
 * 小程序静态配置文件生成工具函数。
 */

import type { UserConfig } from '@/config/user-config.js'

/**
 * 生成 project.config.json 配置对象（完整合并用户自定义的 setting / packOptions / condition 等字段）。
 */
export function buildProjectConfig(appId: string, userProjectConfig: UserConfig['project']) {
  const defaultIgnore = [
    {
      type: 'file' as const,
      value: '.eslintrc.js'
    },
    {
      type: 'file' as const,
      value: '.gitignore'
    },
    {
      type: 'file' as const,
      value: 'README.md'
    }
  ]

  const defaultSetting = {
    urlCheck: false,
    es6: true,
    enhance: true,
    postcss: true,
    preloadBackgroundData: false,
    minified: true,
    newFeature: true,
    coverView: true,
    nodeModules: false,
    autoAudits: false,
    showShadowRootInWxmlPanel: true,
    scopeDataCheck: false,
    uglifyFileName: false,
    checkInvalidKey: true,
    checkSiteMap: true,
    uploadWithSourceMap: true,
    compileHotReLoad: false,
    lazyloadPlaceholderEnable: false,
    useMultiFrameRuntime: true,
    useApiHook: true,
    useApiHostProcess: true,
    babelSetting: {
      ignore: [] as string[],
      disablePlugins: [] as string[],
      outputPath: ''
    },
    enableEngineNative: false,
    useIsolateContext: true,
    userConfirmedBundleSwitch: false,
    packNpmManually: false,
    packNpmRelationList: [] as Array<{ packageJsonPath: string; miniprogramNpmDistDir: string }>,
    minifyWXSS: true,
    disableUseStrict: false,
    minifyWXML: true,
    showES6CompileOption: false,
    useCompilerPlugins: false
  }

  const defaultCondition = {
    search: { list: [] },
    conversation: { list: [] },
    game: { list: [] },
    plugin: { list: [] },
    gamePlugin: { list: [] },
    miniprogram: { list: [] }
  }

  return {
    description: userProjectConfig?.description || '由 Vue3 微信小程序编译器生成的项目',
    packOptions: {
      ...userProjectConfig?.packOptions,
      ignore: userProjectConfig?.packOptions?.ignore ?? defaultIgnore
    },
    setting: {
      ...defaultSetting,
      ...userProjectConfig?.setting,
      babelSetting: {
        ...defaultSetting.babelSetting,
        ...userProjectConfig?.setting?.babelSetting
      }
    },
    compileType: userProjectConfig?.compileType || 'miniprogram',
    libVersion: userProjectConfig?.libVersion || '3.8.12',
    appid: userProjectConfig?.appid || appId,
    projectname: userProjectConfig?.projectname || 'vue3-miniprogram',
    debugOptions: {
      hidedInDevtools: [] as string[],
      ...userProjectConfig?.debugOptions
    },
    scripts: {
      ...userProjectConfig?.scripts
    },
    staticServerOptions: {
      baseURL: '',
      servePath: '',
      ...userProjectConfig?.staticServerOptions
    },
    isGameTourist: false,
    condition: {
      ...defaultCondition,
      ...userProjectConfig?.condition,
      miniprogram: {
        ...defaultCondition.miniprogram,
        ...userProjectConfig?.condition?.miniprogram
      }
    }
  }
}

/**
 * 生成 sitemap.json 配置对象。
 */
export function buildSitemapConfig() {
  return {
    desc: 'sitemap 配置文件',
    rules: [
      {
        action: 'allow',
        page: '*'
      }
    ]
  }
}

/**
 * 生成小程序 TypeScript 配置对象。
 */
export function buildTSConfig() {
  return {
    compilerOptions: {
      target: 'ES2018',
      lib: ['ES2018'],
      allowJs: true,
      skipLibCheck: true,
      experimentalDecorators: true,
      noImplicitAny: false,
      allowSyntheticDefaultImports: true,
      strict: true,
      forceConsistentCasingInFileNames: true,
      moduleResolution: 'node',
      baseUrl: '.',
      typeRoots: [
        './typings'
      ],
      types: [
        'miniprogram-api-typings'
      ],
      paths: {
        '*': ['./typings/*']
      }
    },
    include: [
      './**/*.ts'
    ],
    exclude: [
      'node_modules'
    ]
  }
}
