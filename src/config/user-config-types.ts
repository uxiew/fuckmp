/**
 * 用户配置类型定义。
 */

import type { CompileMode, CompilerOptions } from '@/types/compiler.js'
import type { SubPackageConfig } from '@/types/miniprogram.js'

/**
 * 统一项目配置接口（支持在同一份 fuckmp.config.ts 中声明编译器参数与小程序应用/页面/组件/工程配置）
 */
export interface UserConfig {
  /** 编译输入目录 */
  input?: string
  /** 编译输出目录 */
  output?: string
  /** 编译模式 */
  mode?: CompileMode
  /** 小程序 AppID */
  appId?: string
  /** 框架版本 */
  framework?: 'vue3'
  /** 编译特性开关 */
  features?: Partial<CompilerOptions['features']>
  /** 编译优化开关 */
  optimization?: Partial<CompilerOptions['optimization']>
  /** 代码注入控制 */
  injection?: {
    pureMode?: boolean
    page?: Partial<CompilerOptions['injection']['page']>
    component?: Partial<CompilerOptions['injection']['component']>
    reactivity?: Partial<CompilerOptions['injection']['reactivity']>
  }
  crossPackagePlaceholder?: string

  /** Convert CSS px to rpx using a 375px design width. */
  css?: {
    pxToRpx?: boolean
  }

  /** 应用配置 */
  app?: {
    pages?: string[]
    /** 应用 ID */
    appid?: string
    /** 应用名称 */
    name?: string
    /** 窗口配置 */
    window?: {
      navigationBarBackgroundColor?: string
      navigationBarTextStyle?: 'black' | 'white'
      navigationBarTitleText?: string
      backgroundColor?: string
      backgroundTextStyle?: 'light' | 'dark'
      enablePullDownRefresh?: boolean
      onReachBottomDistance?: number
    }
    /** 标签栏配置 */
    tabBar?: {
      color?: string
      selectedColor?: string
      backgroundColor?: string
      borderStyle?: 'black' | 'white'
      list?: Array<{
        pagePath: string
        text: string
        iconPath?: string
        selectedIconPath?: string
      }>
    }
    /** 网络超时配置 */
    networkTimeout?: {
      request?: number
      downloadFile?: number
      uploadFile?: number
      connectSocket?: number
    }
    /** 调试配置 */
    debug?: boolean
    /** 分包配置 */
    subpackages?: SubPackageConfig[]
    subPackages?: SubPackageConfig[]
    usingComponents?: Record<string, string>
    /** 微信基础库 3.x 按需注入与组件框架配置 */
    lazyCodeLoading?: 'requiredComponents'
    componentFramework?: 'glass-easel' | 'exparser'
    glassEaselWebview?: boolean
    renderer?: 'webview' | 'skyline'
    rendererOptions?: {
      skyline?: {
        defaultDisplayBlock?: boolean
        defaultContentBox?: boolean
        tagNameStyleIsolation?: 'isolated' | 'legacy'
        keyframeStyleIsolation?: 'isolated' | 'legacy'
        disableABTest?: boolean
      }
    }
  }

  /** 页面配置 */
  pages?: {
    [pagePath: string]: {
      navigationBarBackgroundColor?: string
      navigationBarTextStyle?: 'black' | 'white'
      navigationBarTitleText?: string
      backgroundColor?: string
      backgroundTextStyle?: 'light' | 'dark'
      enablePullDownRefresh?: boolean
      onReachBottomDistance?: number
      disableScroll?: boolean
      usingComponents?: Record<string, string>
      componentFramework?: 'glass-easel' | 'exparser'
      glassEaselWebview?: boolean
      renderer?: 'webview' | 'skyline'
    }
  }

  /** 页面标题映射配置 */
  pageTitles?: {
    [pageName: string]: string
  }

  /** 组件配置 */
  components?: {
    [componentPath: string]: {
      component?: boolean
      usingComponents?: Record<string, string>
      styleIsolation?: 'isolated' | 'apply-shared' | 'shared'
      componentFramework?: 'glass-easel' | 'exparser'
      glassEaselWebview?: boolean
      options?: {
        multipleSlots?: boolean
        addGlobalClass?: boolean
        styleIsolation?: 'isolated' | 'apply-shared' | 'shared'
        virtualHost?: boolean
        pureDataPattern?: string
      }
    }
  }

  /** 项目配置 */
  project?: {
    description?: string
    projectname?: string
    packOptions?: {
      ignore?: Array<{
        type: 'file' | 'folder'
        value: string
      }>
    }
    setting?: {
      urlCheck?: boolean
      es6?: boolean
      enhance?: boolean
      postcss?: boolean
      preloadBackgroundData?: boolean
      minified?: boolean
      newFeature?: boolean
      coverView?: boolean
      nodeModules?: boolean
      autoAudits?: boolean
      showShadowRootInWxmlPanel?: boolean
      scopeDataCheck?: boolean
      uglifyFileName?: boolean
      checkInvalidKey?: boolean
      checkSiteMap?: boolean
      uploadWithSourceMap?: boolean
      compileHotReLoad?: boolean
      lazyloadPlaceholderEnable?: boolean
      useMultiFrameRuntime?: boolean
      useApiHook?: boolean
      useApiHostProcess?: boolean
      babelSetting?: {
        ignore?: string[]
        disablePlugins?: string[]
        outputPath?: string
      }
      enableEngineNative?: boolean
      useIsolateContext?: boolean
      userConfirmedBundleSwitch?: boolean
      packNpmManually?: boolean
      packNpmRelationList?: Array<{
        packageJsonPath: string
        miniprogramNpmDistDir: string
      }>
      minifyWXSS?: boolean
      disableUseStrict?: boolean
      minifyWXML?: boolean
      showES6CompileOption?: boolean
      useCompilerPlugins?: boolean
      skylineRenderEnable?: boolean
      useGlassEaselForWxml?: boolean
      compileWorklet?: boolean
      swc?: boolean
      disableSWC?: boolean
    }
    compileType?: 'miniprogram' | 'plugin'
    libVersion?: string
    appid?: string
    debugOptions?: {
      hidedInDevtools?: string[]
    }
    scripts?: Record<string, string>
    staticServerOptions?: {
      baseURL?: string
      servePath?: string
    }
    condition?: {
      search?: {
        list?: Array<{
          desc: string
          keyword: string
        }>
      }
      conversation?: {
        list?: Array<{
          desc: string
          service: string
        }>
      }
      game?: {
        list?: Array<{
          desc: string
          pathName: string
        }>
      }
      plugin?: {
        list?: Array<{
          desc: string
          plugin: string
          mode: string
        }>
      }
      gamePlugin?: {
        list?: Array<{
          desc: string
          plugin: string
          mode: string
        }>
      }
      miniprogram?: {
        list?: Array<{
          desc: string
          pathName: string
          query?: string
          launchMode?: 'default' | 'cold'
          scene?: number
        }>
      }
    }
  }
}
