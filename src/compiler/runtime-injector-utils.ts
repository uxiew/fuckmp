/**
 * RuntimeInjector 的配置与生成文件写入 helper。
 */

import type { CompilerOptions } from '../types/compiler.js'
import type { RuntimeInjectionConfig } from './runtime-injector.js'
import { FUCKMP_VERSION } from '../version.js'

/**
 * 运行时基础配置（自包含定义，避免 RuntimeInjector 反向依赖遗留的 RuntimeIntegration 模块树）。
 */
export interface RuntimeBaseConfig {
  /** 是否启用运行时库 */
  enableRuntime: boolean
  /** 运行时库路径 */
  runtimePath: string
  /** 是否自动注入 */
  autoInject: boolean
  /** 运行时配置 */
  runtimeConfig: {
    debug: boolean
    performance: boolean
  }
  /** 插件配置 */
  plugins: {
    enableAll: boolean
    include: string[]
    exclude: string[]
  }
}

/**
 * 创建默认运行时基础配置。
 */
export function createDefaultRuntimeBaseConfig(
  compilerOptions: Pick<CompilerOptions, 'mode'>
): RuntimeBaseConfig {
  return {
    enableRuntime: true,
    runtimePath: './runtime/index.js',
    autoInject: true,
    runtimeConfig: {
      debug: compilerOptions.mode === 'development',
      performance: false
    },
    plugins: {
      enableAll: true,
      include: [],
      exclude: []
    }
  }
}

/**
 * 基于运行时基础配置和编译模式创建运行时注入默认配置。
 */
export function createRuntimeInjectionConfig(
  baseConfig: RuntimeBaseConfig,
  compilerOptions: Pick<CompilerOptions, 'mode'>
): RuntimeInjectionConfig {
  return {
    ...baseConfig,
    treeshaking: true,
    minify: compilerOptions.mode === 'production',
    codeSplitting: true,
    chunkStrategy: 'feature',
    runtimeVersion: FUCKMP_VERSION,
    customModules: []
  }
}

/**
 * 递归创建目录并写入 RuntimeInjector 生成的文件。
 */
export async function writeRuntimeGeneratedFiles(
  outputDir: string,
  files: Array<{ path: string; content: string }>,
  debug?: (message: string) => void
): Promise<void> {
  const fs = await import('fs/promises')
  const path = await import('path')

  for (const file of files) {
    const filePath = path.join(outputDir, file.path)
    const fileDir = path.dirname(filePath)

    await fs.mkdir(fileDir, { recursive: true })
    await fs.writeFile(filePath, file.content, 'utf-8')

    debug?.(`生成文件: ${file.path} (${file.content.length} 字节)`)
  }
}
