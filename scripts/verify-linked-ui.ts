#!/usr/bin/env tsx

/**
 * 开发期双仓协同回归门禁：
 * 当同级目录存在 `../fuckmp-ui` 时，先确保当前编译器产物已构建，再联动运行 `../fuckmp-ui` 的全套校验门禁。
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

function hasCommand(command: string): boolean {
  const probe = spawnSync('which', [command], { stdio: 'ignore', env: process.env })
  return probe.status === 0
}

function runStep(command: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolveStep, rejectStep) => {
    const child = spawn(command, args, {
      cwd,
      stdio: 'inherit',
      env: {
        ...process.env,
        PATH: [
          resolve(cwd, 'node_modules/.bin'),
          resolve(cwd, '../fuckmp/node_modules/.bin'),
          process.env.PATH ?? ''
        ].join(':')
      }
    })
    child.on('error', rejectStep)
    child.on('close', code => {
      if (code === 0) {
        resolveStep()
        return
      }
      rejectStep(new Error(`${command} ${args.join(' ')} exited with code ${code}`))
    })
  })
}

async function main(): Promise<void> {
  const compilerRoot = process.cwd()
  const linkedUiRoot = resolve(compilerRoot, '../fuckmp-ui')

  if (!existsSync(resolve(linkedUiRoot, 'package.json'))) {
    console.log('⏭️  未检测到同级 ../fuckmp-ui 仓库，跳过双仓协同回归测试')
    return
  }

  const pm = hasCommand('pnpm') ? 'pnpm' : 'npm'
  console.log(`🔗 检测到同级 fuckmp-ui 仓库，使用 ${pm} 构建当前编译器并执行双仓联动验收...`)
  await runStep(pm, ['run', 'build'], compilerRoot)

  if (pm === 'pnpm') {
    await runStep('pnpm', ['run', 'verify'], linkedUiRoot)
  } else {
    for (const script of ['check:generated', 'type-check', 'lint:check', 'check:exports', 'test']) {
      await runStep('npm', ['run', script], linkedUiRoot)
    }
    await runStep('npm', ['run', 'build'], resolve(linkedUiRoot, 'examples/ui-showcase'))
  }
  console.log('✅ fuckmp ↔ fuckmp-ui 双仓协同回归验收全部通过')
}

main().catch(error => {
  console.error('❌ 双仓协同回归验收失败:', error)
  process.exit(1)
})
