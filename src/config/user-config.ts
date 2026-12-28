/**
 * 用户配置管理
 */

import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, dirname } from 'node:path'
import { Script, createContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { logger } from '@/utils/index.js'
import type { UserConfig } from './user-config-types.js'
import {
  createDefaultUserConfig,
  normalizeJavaScriptConfigSource,
  normalizeUserConfigExport
} from './user-config-utils.js'

export type { UserConfig } from './user-config-types.js'

/**
 * 类型安全的用户配置定义辅助函数。
 */
export function defineConfig<T extends UserConfig>(config: T): T {
  return config
}

/**
 * 用户配置管理器
 */
export class UserConfigManager {
  private config: UserConfig = {}
  private configPath: string = ''

  /**
   * 加载用户配置
   */
  loadConfig(projectRoot: string, fallbackRoot?: string, explicitConfigPath?: string): UserConfig {
    this.config = {}
    this.configPath = ''

    if (explicitConfigPath) {
      const resolvedExplicit = resolve(explicitConfigPath)
      if (existsSync(resolvedExplicit)) {
        const loadedExplicit = this.loadConfigFile(resolvedExplicit)
        if (loadedExplicit) {
          this.configPath = resolvedExplicit
          this.config = loadedExplicit
          logger.info(`加载用户配置: ${explicitConfigPath}`)
          return this.config
        }
      }
    }

    // 查找配置文件（同时兼容 fuckmp.config.* 与 vue3mp.config.*）
    const configFiles = [
      'fuckmp.config.ts',
      'fuckmp.config.mts',
      'fuckmp.config.js',
      'fuckmp.config.mjs',
      'fuckmp.config.json',
      'vue3mp.config.js',
      'vue3mp.config.mjs',
      'vue3mp.config.ts',
      'vue3mp.config.mts',
      'vue3mp.config.json',
      '.vue3mprc.js',
      '.vue3mprc.ts',
      '.vue3mprc.json'
    ]

    for (const configFile of configFiles) {
      const candidatePath = resolve(projectRoot, configFile)
      if (existsSync(candidatePath)) {
        const loadedConfig = this.loadConfigFile(candidatePath)
        if (loadedConfig) {
          this.configPath = candidatePath
          this.config = loadedConfig
          logger.info(`加载用户配置: ${configFile}`)
          break
        }
      }
    }

    // 如果没有找到配置文件，使用默认配置
    if (!this.configPath) {
      if (fallbackRoot && resolve(fallbackRoot) !== resolve(projectRoot)) {
        return this.loadConfig(fallbackRoot)
      }
      logger.debug('未找到用户配置文件，使用默认配置')
      this.config = createDefaultUserConfig()
    }

    return this.config
  }

  /**
   * 获取配置
   */
  getConfig(): UserConfig {
    return this.config
  }

  getLoadedConfig(): UserConfig | undefined {
    return this.configPath ? this.config : undefined
  }

  /**
   * 获取应用配置
   */
  getAppConfig(): UserConfig['app'] {
    return this.config.app || {}
  }

  /**
   * 获取页面配置
   */
  getPageConfig(pagePath: string) {
    return this.config.pages?.[pagePath] || {}
  }

  /**
   * 获取组件配置
   */
  getComponentConfig(componentPath: string) {
    return this.config.components?.[componentPath] || {}
  }

  /**
   * 获取页面标题映射
   */
  getPageTitles(): UserConfig['pageTitles'] {
    return this.config.pageTitles || {}
  }

  /**
   * 获取默认配置（公共方法）
   */
  getDefaultConfigValues(): UserConfig {
    return createDefaultUserConfig()
  }

  /**
   * 获取项目配置
   */
  getProjectConfig(): UserConfig['project'] {
    return this.config.project || {}
  }

  /**
   * 加载配置文件
   */
  private loadConfigFile(configPath: string): UserConfig | null {
    try {
      if (configPath.endsWith('.json')) {
        const content = readFileSync(configPath, 'utf-8')
        return JSON.parse(content)
      }

      if (configPath.endsWith('.js') || configPath.endsWith('.mjs')) {
        return this.loadJavaScriptConfigFile(configPath)
      }

      if (configPath.endsWith('.ts') || configPath.endsWith('.mts')) {
        return this.loadTypeScriptConfigFile(configPath)
      }

      return null
    } catch (error) {
      logger.error(`加载配置文件失败: ${configPath}`, error as Error)
      return {}
    }
  }

  /**
   * 同步加载 JavaScript 用户配置。
   */
  private loadJavaScriptConfigFile(configPath: string): UserConfig {
    const content = readFileSync(configPath, 'utf-8')
    return this.evaluateScriptSource(normalizeJavaScriptConfigSource(content), configPath)
  }

  /**
   * 使用 esbuild 同步编译并加载 TypeScript 用户配置。
   */
  private loadTypeScriptConfigFile(configPath: string): UserConfig {
    const content = readFileSync(configPath, 'utf-8')
    const transpiled = transformSync(content, {
      loader: 'ts',
      format: 'cjs',
      target: 'es2022',
      sourcefile: configPath
    })
    return this.evaluateScriptSource(transpiled.code, configPath)
  }

  private evaluateScriptSource(code: string, configPath: string): UserConfig {
    const moduleObject: { exports: unknown } = { exports: {} }
    const sandbox = {
      module: moduleObject,
      exports: moduleObject.exports,
      require: createRequire(configPath),
      __dirname: dirname(configPath),
      __filename: configPath,
      process,
      console,
      defineConfig: <T>(config: T): T => config
    }
    const script = new Script(code, {
      filename: configPath
    })

    script.runInContext(createContext(sandbox), { timeout: 1000 })

    return normalizeUserConfigExport(moduleObject.exports)
  }
}
