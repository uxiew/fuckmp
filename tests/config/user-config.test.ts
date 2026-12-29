import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'fs'
import { tmpdir } from 'node:os'
import { join } from 'path'
import { UserConfigManager, defineConfig, resolveProjectConfig } from '@/config/user-config.js'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

describe('UserConfigManager', () => {
  it('加载 CommonJS JavaScript 配置文件', async () => {
    const projectRoot = await createProjectRoot('commonjs')
    await writeProjectFile(projectRoot, 'vue3mp.config.js', `
module.exports = {
  app: {
    window: {
      navigationBarTitleText: 'JS 配置标题'
    }
  },
  pageTitles: {
    dashboard: '仪表盘'
  }
}
`)

    const config = new UserConfigManager().loadConfig(projectRoot)

    expect(config.app?.window?.navigationBarTitleText).toBe('JS 配置标题')
    expect(config.pageTitles?.dashboard).toBe('仪表盘')
  })

  it('加载 export default JavaScript 配置文件', async () => {
    const projectRoot = await createProjectRoot('esm')
    await writeProjectFile(projectRoot, 'vue3mp.config.js', `
export default {
  pages: {
    'pages/home': {
      navigationBarTitleText: '首页'
    }
  }
}
`)

    const config = new UserConfigManager().loadConfig(projectRoot)

    expect(config.pages?.['pages/home']?.navigationBarTitleText).toBe('首页')
  })

  it('加载 defineConfig 包裹的 JavaScript 配置文件', async () => {
    const projectRoot = await createProjectRoot('define-config')
    await writeProjectFile(projectRoot, 'vue3mp.config.js', `
export default defineConfig({
  app: {
    name: 'define-config-app'
  }
})
`)

    const config = new UserConfigManager().loadConfig(projectRoot)

    expect(config.app?.name).toBe('define-config-app')
  })

  it('JavaScript 配置优先于 JSON 配置', async () => {
    const projectRoot = await createProjectRoot('priority')
    await writeProjectFile(projectRoot, 'vue3mp.config.js', `
module.exports = {
  app: {
    name: 'from-js'
  }
}
`)
    await writeProjectFile(projectRoot, 'vue3mp.config.json', JSON.stringify({
      app: { name: 'from-json' }
    }))

    const config = new UserConfigManager().loadConfig(projectRoot)

    expect(config.app?.name).toBe('from-js')
  })

  it('原生加载 TypeScript 配置文件（fuckmp.config.ts 与 vue3mp.config.ts）及 defineConfig', async () => {
    const projectRoot = await createProjectRoot('native-ts')
    await writeProjectFile(projectRoot, 'fuckmp.config.ts', `
import type { UserConfig } from 'fuckmp'

const typedConfig: UserConfig = defineConfig({
  app: {
    name: 'from-fuckmp-ts',
    componentFramework: 'glass-easel',
    lazyCodeLoading: 'requiredComponents'
  },
  project: {
    libVersion: '3.8.12'
  }
})

export default typedConfig
`)
    await writeProjectFile(projectRoot, 'vue3mp.config.json', JSON.stringify({
      app: { name: 'from-json' }
    }))

    const config = new UserConfigManager().loadConfig(projectRoot)

    expect(config.app?.name).toBe('from-fuckmp-ts')
    expect(config.app?.componentFramework).toBe('glass-easel')
    expect(config.project?.libVersion).toBe('3.8.12')
  })

  it('支持通过显式 configPath 加载自定义路径的 TypeScript 配置文件', async () => {
    const projectRoot = await createProjectRoot('explicit-ts')
    await writeProjectFile(projectRoot, 'custom.config.ts', `
export default defineConfig({
  app: {
    name: 'from-custom-ts'
  }
})
`)

    const config = new UserConfigManager().loadConfig(
      projectRoot,
      undefined,
      join(projectRoot, 'custom.config.ts')
    )

    expect(config.app?.name).toBe('from-custom-ts')
  })

  it('重复加载不同项目时不会复用上一次配置', async () => {
    const firstProjectRoot = await createProjectRoot('reuse-first')
    const secondProjectRoot = await createProjectRoot('reuse-second')
    await writeProjectFile(firstProjectRoot, 'vue3mp.config.json', JSON.stringify({
      app: { name: 'first-project' }
    }))

    const manager = new UserConfigManager()
    manager.loadConfig(firstProjectRoot)
    const secondConfig = manager.loadConfig(secondProjectRoot)

    expect(secondConfig.app?.name).toBeUndefined()
    expect(secondConfig.app?.window?.navigationBarTitleText).toBe('Vue3 小程序')
  })

  it('resolveProjectConfig 一次性合并编译器选项与用户配置并返回深度冻结快照', async () => {
    const projectRoot = await createProjectRoot('unified-frozen')
    const configFile = join(projectRoot, 'fuckmp.config.ts')
    await writeProjectFile(projectRoot, 'fuckmp.config.ts', `
export default defineConfig({
  input: 'custom-src',
  output: 'custom-dist',
  appId: 'wx-unified-demo',
  css: { pxToRpx: true },
  optimization: { minify: true, sourcemap: false },
  app: {
    name: 'unified-app',
    renderer: 'skyline',
    componentFramework: 'glass-easel'
  },
  pageTitles: {
    home: '统一首页'
  }
})
`)

    const resolved = resolveProjectConfig(
      { configPath: configFile, output: 'cli-override-dist' },
      { cwd: projectRoot, silent: true }
    )

    expect(resolved.hasLoadedUserConfig).toBe(true)
    expect(resolved.configPath).toBe(configFile)
    expect(resolved.compiler.input).toBe('custom-src')
    expect(resolved.compiler.output).toBe('cli-override-dist')
    expect(resolved.compiler.appId).toBe('wx-unified-demo')
    expect(resolved.compiler.optimization.minify).toBe(true)
    expect(resolved.compiler.optimization.sourcemap).toBe(false)
    expect(resolved.css.pxToRpx).toBe(true)
    expect(resolved.app.renderer).toBe('skyline')
    expect(resolved.pageTitles.home).toBe('统一首页')
    expect(Object.isFrozen(resolved)).toBe(true)
    expect(Object.isFrozen(resolved.compiler)).toBe(true)
    expect(Object.isFrozen(resolved.app)).toBe(true)
    expect(() => {
      ;(resolved.css as { pxToRpx: boolean }).pxToRpx = false
    }).toThrow(TypeError)

    const inlineTyped = defineConfig({ input: 'src', output: 'dist', appId: 'touristappid' })
    expect(inlineTyped.input).toBe('src')
  })
})

/**
 * 创建隔离的临时项目根目录。
 */
async function createProjectRoot(name: string): Promise<string> {
  const projectRoot = await fs.mkdtemp(join(tmpdir(), `fuckmp-user-config-${name}-`))
  tempDirs.push(projectRoot)

  return projectRoot
}

/**
 * 写入临时项目文件。
 */
async function writeProjectFile(projectRoot: string, filename: string, content: string): Promise<void> {
  await fs.writeFile(join(projectRoot, filename), content, 'utf-8')
}
