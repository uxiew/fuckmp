/**
 * 用户配置入口与向后兼容适配器。
 *
 * 核心配置发现、解析与深度冻结统一由 `./project-config.ts` 的 `resolveProjectConfig()` 承载。
 */

import { logger } from '@/utils/index.js'
import {
  PROJECT_CONFIG_FILES,
  deepFreeze,
  discoverProjectConfigPath,
  loadProjectConfigFile,
  resolveProjectConfig,
  type ResolveProjectConfigContext,
  type ResolvedProjectConfig
} from './project-config.js'
import type { UserConfig } from './user-config-types.js'
import { createDefaultUserConfig } from './user-config-utils.js'

export type { UserConfig } from './user-config-types.js'
export {
  PROJECT_CONFIG_FILES,
  deepFreeze,
  discoverProjectConfigPath,
  loadProjectConfigFile,
  resolveProjectConfig,
  type ResolveProjectConfigContext,
  type ResolvedProjectConfig
}

/**
 * 类型安全的用户配置定义辅助函数。
 */
export function defineConfig<T extends UserConfig>(config: T): T {
  return config
}

/**
 * @deprecated 请改用 `resolveProjectConfig()` 一次性获取深度冻结的单一项目配置快照。
 */
export class UserConfigManager {
  private config: UserConfig = {}
  private configPath: string = ''

  loadConfig(projectRoot: string, fallbackRoot?: string, explicitConfigPath?: string): UserConfig {
    this.config = {}
    this.configPath = ''

    const discovered = discoverProjectConfigPath(projectRoot, fallbackRoot, explicitConfigPath)
    if (discovered) {
      this.configPath = discovered.path
      try {
        this.config = loadProjectConfigFile(discovered.path)
        logger.info(`加载用户配置: ${discovered.displayName}`)
      } catch (error) {
        logger.error(`加载配置文件失败: ${discovered.path}`, error as Error)
        this.config = {}
      }
    } else {
      logger.debug('未找到用户配置文件，使用默认配置')
      this.config = createDefaultUserConfig()
    }

    return this.config
  }

  getConfig(): UserConfig {
    return this.config
  }

  getLoadedConfig(): UserConfig | undefined {
    return this.configPath ? this.config : undefined
  }

  getAppConfig(): UserConfig['app'] {
    return this.config.app || {}
  }

  getPageConfig(pagePath: string) {
    return this.config.pages?.[pagePath] || {}
  }

  getComponentConfig(componentPath: string) {
    return this.config.components?.[componentPath] || {}
  }

  getPageTitles(): UserConfig['pageTitles'] {
    return this.config.pageTitles || {}
  }

  getDefaultConfigValues(): UserConfig {
    return createDefaultUserConfig()
  }

  getProjectConfig(): UserConfig['project'] {
    return this.config.project || {}
  }
}
