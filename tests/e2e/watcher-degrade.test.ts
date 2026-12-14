/**
 * watch/watchEffect/onWatcherCleanup 在原生微信小程序目标下的明确降级测试。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'path'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { createTestFile, getTestDir, removeTestFile } from '../setup.js'

describe('watch/watchEffect/onWatcherCleanup 原生目标降级', () => {
  let compiler: Vue3MiniprogramCompiler
  let testFiles: string[] = []

  beforeEach(() => {
    compiler = new Vue3MiniprogramCompiler({
      input: getTestDir(),
      output: join(getTestDir(), 'output'),
      appId: 'test-app-id',
      features: {
        scriptSetup: true,
        typescript: true,
        scss: true,
        compositionApi: true,
        emits: true,
        slots: true,
        provide: false
      }
    })
  })

  afterEach(async () => {
    for (const file of testFiles) {
      await removeTestFile(file)
    }
    testFiles = []
  })

  it('应该在无法静态追踪的 watcher 调用行报错', async () => {
    const componentContent = `<template>
  <view>{{ count }}</view>
</template>

<script setup lang="ts">
import { ref, watch, watchEffect, onWatcherCleanup } from 'vue'

const count = ref(0)
const dynamicSource = () => count

watch(dynamicSource(), () => {
  onWatcherCleanup(() => {})
})

watchEffect((onCleanup) => {
  onCleanup(() => {})
})
</script>`

    const componentPath = await createTestFile('components/WatcherCard.vue', componentContent)
    testFiles.push('components/WatcherCard.vue')

    await expect(compiler.compileFile(componentPath)).rejects.toThrow(/WatcherCard\.vue:11: watch 无法等价映射/)
  })
})
