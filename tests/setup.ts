/**
 * 测试环境设置（每测试文件独立临时目录，支持多核并行测试且不污染仓库目录）
 */

import { beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { logger } from '@/utils/index.js'
import { mkdtempSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// 测试环境不依赖最新浏览器兼容数据；避免 Browserslist 在 CI/本地测试中输出过期数据提示。
process.env.BROWSERSLIST_IGNORE_OLD_DATA ??= '1'

const isolatedSuiteTestDir = mkdtempSync(join(tmpdir(), 'fuckmp-vitest-suite-'))

beforeAll(async () => {
  logger.setLevel('error')
  await ensureTestDir()
})

afterAll(async () => {
  await cleanupTestDir()
})

beforeEach(() => {})

afterEach(() => {})

/**
 * 确保测试目录存在
 */
async function ensureTestDir(): Promise<void> {
  await fs.mkdir(isolatedSuiteTestDir, { recursive: true })
}

/**
 * 清理测试目录
 */
async function cleanupTestDir(): Promise<void> {
  try {
    await fs.rm(isolatedSuiteTestDir, { recursive: true, force: true })
  } catch {
    // 忽略清理错误
  }
}

/**
 * 获取当前测试套件独立的临时目录路径
 */
export function getTestDir(): string {
  return isolatedSuiteTestDir
}

/**
 * 创建测试文件
 */
export async function createTestFile(filename: string, content: string): Promise<string> {
  const filePath = join(isolatedSuiteTestDir, filename)
  await fs.mkdir(dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content, 'utf-8')
  return filePath
}

/**
 * 读取测试文件
 */
export async function readTestFile(filename: string): Promise<string> {
  return fs.readFile(join(isolatedSuiteTestDir, filename), 'utf-8')
}

/**
 * 删除测试文件
 */
export async function removeTestFile(filename: string): Promise<void> {
  try {
    await fs.unlink(join(isolatedSuiteTestDir, filename))
  } catch {
    // 忽略删除错误
  }
}

/**
 * 创建测试 Vue 文件
 */
export function createTestVueFile(options: {
  template?: string
  script?: string
  style?: string
  lang?: string
  setup?: boolean
}): string {
  const {
    template = '<template><view>Test</view></template>',
    script = 'console.log("test")',
    style = '.test { color: red; }',
    lang = 'js',
    setup = false
  } = options

  const scriptTag = setup
    ? `<script setup lang="${lang}">\n${script}\n</script>`
    : `<script lang="${lang}">\n${script}\n</script>`

  return `${template}

${scriptTag}

<style scoped>
${style}
</style>`
}

/**
 * 测试工具函数
 */
export const testUtils = {
  wait: (ms: number) => new Promise(resolve => setTimeout(resolve, ms)),

  mockAsync: <T>(value: T, delay = 10): Promise<T> => {
    return new Promise(resolve => {
      setTimeout(() => resolve(value), delay)
    })
  },

  createMock: <T extends (...args: any[]) => any>(implementation?: T) => {
    const calls: Parameters<T>[] = []
    const mock = ((...args: Parameters<T>) => {
      calls.push(args)
      return implementation?.(...args)
    }) as T & { calls: Parameters<T>[] }

    mock.calls = calls
    return mock
  },

  expectError: async (fn: () => Promise<any>, expectedMessage?: string) => {
    try {
      await fn()
      throw new Error('Expected function to throw an error')
    } catch (error) {
      if (expectedMessage && !(error as Error).message.includes(expectedMessage)) {
        throw new Error(`Expected error message to contain "${expectedMessage}", got "${(error as Error).message}"`, {
          cause: error
        })
      }
    }
  }
}

/**
 * 性能测试工具
 */
export class PerformanceTest {
  private startTime: number = 0
  private measurements: Map<string, number[]> = new Map()

  start(): void {
    this.startTime = performance.now()
  }

  end(name: string): number {
    const duration = performance.now() - this.startTime

    if (!this.measurements.has(name)) {
      this.measurements.set(name, [])
    }

    this.measurements.get(name)!.push(duration)
    return duration
  }

  getAverage(name: string): number {
    const times = this.measurements.get(name) || []
    return times.length > 0 ? times.reduce((a, b) => a + b, 0) / times.length : 0
  }

  getMin(name: string): number {
    const times = this.measurements.get(name) || []
    return times.length > 0 ? Math.min(...times) : 0
  }

  getMax(name: string): number {
    const times = this.measurements.get(name) || []
    return times.length > 0 ? Math.max(...times) : 0
  }

  clear(): void {
    this.measurements.clear()
  }

  generateReport(): string {
    const reports: string[] = ['性能测试报告:']

    this.measurements.forEach((times, name) => {
      const avg = this.getAverage(name)
      const min = this.getMin(name)
      const max = this.getMax(name)

      reports.push(`${name}:`)
      reports.push(`  平均: ${avg.toFixed(2)}ms`)
      reports.push(`  最小: ${min.toFixed(2)}ms`)
      reports.push(`  最大: ${max.toFixed(2)}ms`)
      reports.push(`  次数: ${times.length}`)
    })

    return reports.join('\n')
  }
}

/**
 * 内存使用监控
 */
export class MemoryMonitor {
  private baseline: NodeJS.MemoryUsage | null = null

  setBaseline(): void {
    this.baseline = process.memoryUsage()
  }

  getUsage(): NodeJS.MemoryUsage {
    return process.memoryUsage()
  }

  getGrowth(): NodeJS.MemoryUsage | null {
    if (!this.baseline) return null

    const current = this.getUsage()
    return {
      rss: current.rss - this.baseline.rss,
      heapTotal: current.heapTotal - this.baseline.heapTotal,
      heapUsed: current.heapUsed - this.baseline.heapUsed,
      external: current.external - this.baseline.external,
      arrayBuffers: current.arrayBuffers - this.baseline.arrayBuffers
    }
  }

  formatBytes(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB']
    let size = Math.abs(bytes)
    let unitIndex = 0

    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024
      unitIndex++
    }

    const sign = bytes < 0 ? '-' : ''
    return `${sign}${size.toFixed(1)} ${units[unitIndex]}`
  }

  generateReport(): string {
    const usage = this.getUsage()
    const growth = this.getGrowth()

    const reports = [
      '内存使用报告:',
      `RSS: ${this.formatBytes(usage.rss)}`,
      `Heap Total: ${this.formatBytes(usage.heapTotal)}`,
      `Heap Used: ${this.formatBytes(usage.heapUsed)}`,
      `External: ${this.formatBytes(usage.external)}`
    ]

    if (growth) {
      reports.push('', '内存增长:')
      reports.push(`RSS: ${this.formatBytes(growth.rss)}`)
      reports.push(`Heap Total: ${this.formatBytes(growth.heapTotal)}`)
      reports.push(`Heap Used: ${this.formatBytes(growth.heapUsed)}`)
      reports.push(`External: ${this.formatBytes(growth.external)}`)
    }

    return reports.join('\n')
  }
}
