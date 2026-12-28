import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { compilerConstructor, configManagerFromFile, loggerMock } = vi.hoisted(() => ({
  compilerConstructor: vi.fn(),
  configManagerFromFile: vi.fn(),
  loggerMock: {
    setLevel: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    getLevel: vi.fn(() => 'info')
  }
}))

vi.mock('@/compiler/index.js', () => ({
  Vue3MiniprogramCompiler: compilerConstructor,
  ConfigManager: {
    fromFile: configManagerFromFile
  }
}))

vi.mock('@/utils/index.js', () => ({
  logger: loggerMock
}))

describe('build command', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('未显式传 input/output 时保留配置文件中的路径和优化项', async () => {
    configManagerFromFile.mockResolvedValueOnce({
      getOptions: () => ({
        input: 'configured-src',
        output: 'configured-dist',
        optimization: {
          minify: false,
          sourcemap: true,
          treeshaking: false,
          incremental: false
        }
      })
    })
    compilerConstructor.mockImplementationOnce(function () {
      return {
        compile: vi.fn(async () => ({
          errors: [],
          success: [],
          stats: {
            success: 0,
            failed: 0,
            duration: 0
          }
        }))
      }
    })
    const { createBuildCommand } = await import('@/cli/commands/build.js')
    const program = new Command().addCommand(createBuildCommand())

    await program.parseAsync([
      'node',
      'fuckmp',
      'build',
      '--config',
      'vue3mp.config.js'
    ])

    expect(configManagerFromFile).toHaveBeenCalledWith('vue3mp.config.js', { mode: 'production' })
    expect(compilerConstructor).toHaveBeenCalledWith(expect.objectContaining({
      input: 'configured-src',
      output: 'configured-dist',
      optimization: {
        minify: false,
        sourcemap: true,
        treeshaking: false,
        incremental: false
      }
    }))
  })

  it('显式生产优化参数覆盖配置文件中的优化项', async () => {
    configManagerFromFile.mockResolvedValueOnce({
      getOptions: () => ({
        input: 'configured-src',
        output: 'configured-dist',
        optimization: {
          minify: false,
          sourcemap: true,
          treeshaking: false,
          incremental: false
        }
      })
    })
    compilerConstructor.mockImplementationOnce(function () {
      return {
        compile: vi.fn(async () => ({
          errors: [],
          success: [],
          stats: {
            success: 0,
            failed: 0,
            duration: 0
          }
        }))
      }
    })
    const { createBuildCommand } = await import('@/cli/commands/build.js')
    const program = new Command().addCommand(createBuildCommand())

    await program.parseAsync([
      'node',
      'fuckmp',
      'build',
      '--config',
      'vue3mp.config.js',
      '--minify',
      '--no-sourcemap'
    ])

    expect(compilerConstructor).toHaveBeenCalledWith(expect.objectContaining({
      input: 'configured-src',
      output: 'configured-dist',
      optimization: {
        minify: true,
        sourcemap: false,
        treeshaking: false,
        incremental: false
      }
    }))
  })

  it('配置文件中的 input/output 路径等价时合并后提前诊断', async () => {
    configManagerFromFile.mockResolvedValueOnce({
      getOptions: () => ({
        input: 'configured-src',
        output: './configured-src'
      })
    })
    const exit = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null | undefined) => {
      throw new Error(`process.exit(${code})`)
    })
    const { createBuildCommand } = await import('@/cli/commands/build.js')
    const program = new Command().addCommand(createBuildCommand())

    await expect(program.parseAsync([
      'node',
      'fuckmp',
      'build',
      '--config',
      'vue3mp.config.js'
    ])).rejects.toThrow('process.exit(1)')

    expect(loggerMock.error).toHaveBeenCalledWith('构建参数无效')
    expect(loggerMock.error).toHaveBeenCalledWith('输入目录和输出目录不能相同')
    expect(compilerConstructor).not.toHaveBeenCalled()
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('输入目录和输出目录相同时提前给出明确诊断且不启动编译器', async () => {
    await expectInvalidSamePathToExit(['--input', 'src', '--output', 'src'])
  })

  it('输入目录和输出目录路径等价时提前给出明确诊断', async () => {
    await expectInvalidSamePathToExit(['--input', './src', '--output', 'src'])
  })

  it('显式配置文件加载失败时提前给出明确诊断且不启动编译器', async () => {
    const configError = new Error('ENOENT: no such file or directory')
    configManagerFromFile.mockRejectedValueOnce(configError)
    const exit = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null | undefined) => {
      throw new Error(`process.exit(${code})`)
    })
    const { createBuildCommand } = await import('@/cli/commands/build.js')
    const program = new Command().addCommand(createBuildCommand())

    await expect(program.parseAsync([
      'node',
      'fuckmp',
      'build',
      '--config',
      'missing.config.js'
    ])).rejects.toThrow('process.exit(1)')

    expect(configManagerFromFile).toHaveBeenCalledWith('missing.config.js', { mode: 'production' })
    expect(loggerMock.error).toHaveBeenCalledWith('配置文件加载失败: missing.config.js', configError)
    expect(compilerConstructor).not.toHaveBeenCalled()
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('编译返回明确降级能力错误时输出迁移诊断建议', async () => {
    await expectCompileErrorsToExit([
      {
        file: 'src/pages/profile.vue',
        message: 'watch 无法等价映射到原生微信小程序'
      }
    ])

    expect(loggerMock.error).toHaveBeenCalledWith('\n诊断建议:')
    expect(loggerMock.error).toHaveBeenCalledWith(
      expect.stringContaining('明确降级的 Vue 能力')
    )
    expect(loggerMock.error).toHaveBeenCalledWith(
      expect.stringContaining('docs/latest-platform-baseline.md')
    )
    expect(loggerMock.error).toHaveBeenCalledWith(
      expect.stringContaining('docs/migration-guide.md')
    )
  })

  it('编译返回 AppID/DevTools 错误时输出环境诊断建议', async () => {
    await expectCompileErrorsToExit([
      {
        file: 'project.config.json',
        message: 'AppID 不合法, invalid appid'
      }
    ])

    expect(loggerMock.error).toHaveBeenCalledWith('\n诊断建议:')
    expect(loggerMock.error).toHaveBeenCalledWith(
      expect.stringContaining('合法微信小程序 AppID')
    )
    expect(loggerMock.error).toHaveBeenCalledWith(
      expect.stringContaining('WECHAT_IDE_CLI')
    )
  })

  it('编译返回输入目录错误时输出路径诊断建议', async () => {
    await expectCompileErrorsToExit([
      {
        file: 'missing-src',
        message: '输入目录不存在或不可访问: missing-src'
      }
    ])

    expect(loggerMock.error).toHaveBeenCalledWith('\n诊断建议:')
    expect(loggerMock.error).toHaveBeenCalledWith(
      expect.stringContaining('--input')
    )
    expect(loggerMock.error).toHaveBeenCalledWith(
      expect.stringContaining('vue3mp.config.js')
    )
  })
})

async function expectInvalidSamePathToExit(args: string[]): Promise<void> {
  const exit = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null | undefined) => {
    throw new Error(`process.exit(${code})`)
  })
  const { createBuildCommand } = await import('@/cli/commands/build.js')
  const program = new Command().addCommand(createBuildCommand())

  await expect(program.parseAsync([
    'node',
    'fuckmp',
    'build',
    ...args
  ])).rejects.toThrow('process.exit(1)')

  expect(loggerMock.error).toHaveBeenCalledWith('构建参数无效')
  expect(loggerMock.error).toHaveBeenCalledWith('输入目录和输出目录不能相同')
  expect(compilerConstructor).not.toHaveBeenCalled()
  expect(exit).toHaveBeenCalledWith(1)
}

async function expectCompileErrorsToExit(errors: Array<{ file: string; message: string }>): Promise<void> {
  const exit = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null | undefined) => {
    throw new Error(`process.exit(${code})`)
  })
  compilerConstructor.mockImplementationOnce(function () {
    return {
      compile: vi.fn(async () => ({
        errors,
        success: [],
        stats: {
          success: 0,
          failed: errors.length,
          duration: 0
        }
      }))
    }
  })
  const { createBuildCommand } = await import('@/cli/commands/build.js')
  const program = new Command().addCommand(createBuildCommand())

  await expect(program.parseAsync([
    'node',
    'fuckmp',
    'build',
    '--input',
    'src',
    '--output',
    'dist'
  ])).rejects.toThrow('process.exit(1)')

  expect(compilerConstructor).toHaveBeenCalled()
  expect(exit).toHaveBeenCalledWith(1)
}
