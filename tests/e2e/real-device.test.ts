/**
 * 真机 / 微信开发者工具自动化 E2E 测试用例
 * 使用 miniprogram-automator 对 examples/real-miniprogram 的真实编译产物进行响应式与交互验收
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import automator from 'miniprogram-automator'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compileRealMiniprogramExample } from '../../scripts/real-miniprogram-devtools-smoke.js'

const runRealDeviceTests = process.env.FUCKMP_REAL_DEVICE_TESTS === '1'
const describeRealDevice = runRealDeviceTests ? describe : describe.skip

async function allocateFreePort(): Promise<number> {
  return new Promise<number>((resolvePort, rejectPort) => {
    const server = createServer()
    server.unref()
    server.on('error', rejectPort)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0
      server.close(err => (err ? rejectPort(err) : resolvePort(port)))
    })
  })
}

describeRealDevice('真机测试 - examples/real-miniprogram 响应式与页面导航', () => {
  let miniProgram: any
  let page: any
  let activeOutputRoot: string | undefined
  let tempOutputDir: string | undefined
  const cliPath = process.env.WECHAT_IDE_CLI || '/Applications/wechatwebdevtools.app/Contents/MacOS/cli'

  beforeAll(async () => {
    const repoRoot = resolve(import.meta.dirname, '../..')
    const inputRoot = resolve(repoRoot, process.env.FUCKMP_REAL_MINIPROGRAM_INPUT || 'examples/real-miniprogram')
    const explicitOutput = process.env.FUCKMP_REAL_MINIPROGRAM_OUTPUT
    const outputRoot = explicitOutput
      ? resolve(repoRoot, explicitOutput)
      : (tempOutputDir = await mkdtemp(join(tmpdir(), 'fuckmp-real-device-')))
    activeOutputRoot = outputRoot

    await compileRealMiniprogramExample({
      inputRoot,
      outputRoot,
      appId: process.env.FUCKMP_REAL_MINIPROGRAM_APPID || 'touristappid'
    })

    miniProgram = await automator.launch({
      cliPath,
      projectPath: outputRoot,
      port: await allocateFreePort(),
      trustProject: true,
      qr: false
    } as any)

    page = await miniProgram.reLaunch('/pages/index/index')
    await page.waitFor(1000)
    page = await miniProgram.currentPage()
  }, 45000)

  afterAll(async () => {
    if (miniProgram) {
      await miniProgram.disconnect().catch(() => {})
    }
    if (activeOutputRoot && existsSync(join(activeOutputRoot, 'project.config.json'))) {
      spawnSync(cliPath, ['close', '--project', activeOutputRoot], { stdio: 'ignore', timeout: 15000 })
      const wechatIdeBin = join(dirname(cliPath), 'wechatide')
      if (existsSync(wechatIdeBin)) {
        spawnSync(wechatIdeBin, ['-c', process.env.WECHAT_IDE_CLIENT || 'Codex', 'project_remove', '--project', activeOutputRoot], {
          stdio: 'ignore',
          timeout: 10000
        })
      }
    }
    if (tempOutputDir) {
      await rm(tempOutputDir, { recursive: true, force: true })
    }
  })

  it('应该在真机环境中正确更新首页 visitCount 与派生 statusText', async () => {
    page = await miniProgram.currentPage()
    if (!page) {
      throw new Error('小程序未启动')
    }

    const initialCount = await page.data('visitCount')
    const displayName = await page.data('displayName')
    expect(typeof initialCount).toBe('number')
    expect(await page.data('statusText')).toBe(`${displayName} 已访问 ${initialCount} 次`)

    const incrementButton = await page.$('.primary-button')
    expect(incrementButton).toBeTruthy()
    await incrementButton.tap()
    await page.waitFor(500)

    const updatedCount = await page.data('visitCount')
    expect(updatedCount).toBe(initialCount + 1)
    expect(await page.data('statusText')).toBe(`${displayName} 已访问 ${updatedCount} 次`)

    const statusElement = await page.$('.muted-text')
    expect(statusElement).toBeTruthy()
    expect(await statusElement.text()).toContain(`已访问 ${updatedCount} 次`)
  })

  it('应该在真机环境中正确处理连续多次响应式状态递增', async () => {
    if (!page) {
      throw new Error('小程序未启动')
    }

    let expectedCount = await page.data('visitCount')
    const incrementButton = await page.$('.primary-button')
    expect(incrementButton).toBeTruthy()

    for (let step = 0; step < 3; step++) {
      await incrementButton.tap()
      await page.waitFor(300)
      expectedCount += 1
      expect(await page.data('visitCount')).toBe(expectedCount)
    }
  })

  it('应该在真机环境中正确导航到 /pages/profile 并更新原生交互状态', async () => {
    if (!page) {
      throw new Error('小程序未启动')
    }

    const profilePage = await miniProgram.switchTab('/pages/profile')
    expect(profilePage).toBeTruthy()
    await profilePage.waitFor(1000)

    expect(await profilePage.data('profileTitle')).toBe('资料页')
    expect(await profilePage.data('profileSummary')).toBe('示例用户 · 真实验收')

    const actionButton = await profilePage.$('.primary-action-button')
    expect(actionButton).toBeTruthy()
    await actionButton.tap()
    await profilePage.waitFor(400)
    expect(await profilePage.data('actionButtonStatus')).toBe('tapped')

    const containerButton = await profilePage.$('.page-container-button')
    expect(containerButton).toBeTruthy()
    await containerButton.tap()
    await profilePage.waitFor(400)
    expect(await profilePage.data('pageContainerVisible')).toBe(true)
  })

  it('应该在真机环境中在快速连续点击压力下保持计数与计算属性一致', async () => {
    page = await miniProgram.reLaunch('/pages/index/index')
    await page.waitFor(1000)

    const startTime = Date.now()
    const incrementButton = await page.$('.primary-button')
    expect(incrementButton).toBeTruthy()

    const initialCount = await page.data('visitCount')
    const displayName = await page.data('displayName')
    const operationCount = 10

    for (let i = 0; i < operationCount; i++) {
      await incrementButton.tap()
      await page.waitFor(50)
    }

    await page.waitFor(1000)

    const finalCount = await page.data('visitCount')
    expect(finalCount).toBe(initialCount + operationCount)
    expect(await page.data('statusText')).toBe(`${displayName} 已访问 ${finalCount} 次`)

    const duration = Date.now() - startTime
    expect(duration).toBeLessThan(8000)
  })
})
