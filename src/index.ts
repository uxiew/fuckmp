/**
 * Vue3 微信小程序编译器主入口文件
 */

import { Vue3MiniprogramCompiler } from './compiler/index.js'
import type { CompilerOptions } from './types/index.js'

// 导出主编译器类
export { Vue3MiniprogramCompiler as default, Vue3MiniprogramCompiler, Vue3MiniprogramCompiler as FuckMPCompiler }

// 导出编译器相关
export * from './compiler/index.js'

// 导出类型定义
export * from './types/index.js'

// 导出解析器
export * from './parser/index.js'

// 导出转换器（避免类型冲突）
export {
  ScriptTransformer,
  TemplateTransformer,
  StyleTransformer
} from './transformer/index.js'

// 导出生成器
export * from './generator/index.js'

// 导出工具函数
export * from './utils/index.js'

/**
 * 创建编译器实例的便捷函数
 */
export function createCompiler(options?: Partial<CompilerOptions>) {
  return new Vue3MiniprogramCompiler(options)
}

/**
 * 编译单个文件的便捷函数
 */
export async function compileFile(
  filePath: string,
  options?: Partial<CompilerOptions>
) {
  const compiler = createCompiler(options)
  return await compiler.compileFile(filePath)
}

/**
 * 编译整个项目的便捷函数
 */
export async function compile(options?: Partial<CompilerOptions>) {
  const compiler = createCompiler(options)
  return await compiler.compile()
}

export {
  PROJECT_CONFIG_FILES,
  UserConfigManager,
  defineConfig,
  discoverProjectConfigPath,
  loadProjectConfigFile,
  resolveProjectConfig,
  type ResolveProjectConfigContext,
  type ResolvedProjectConfig,
  type UserConfig
} from './config/user-config.js'

import { FUCKMP_VERSION } from './version.js'

export { FUCKMP_VERSION, FUCKMP_TEMPLATE_VERSION_RANGE } from './version.js'

/**
 * 版本信息
 */
export const version = FUCKMP_VERSION

/**
 * 编译器信息
 */
export const compilerInfo = {
  name: 'FuckMP',
  version,
  description: '将 Vue3 单文件组件编译为原生微信小程序的编译器工具',
  author: 'uxiew',
  repository: 'github:uxiew/fuckmp',
  license: 'MIT'
}
