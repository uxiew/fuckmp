import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { createWeChatInstance, dispatchWeChatEvent, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'

describe('原生父子挂载生命周期', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'fuckmp-mounted-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  async function compile(page: string, child: string, parent?: string) {
    const input = join(root, 'src')
    const output = join(root, 'dist')
    await Promise.all(['pages', 'components'].map(path => mkdir(join(input, path), { recursive: true })))
    await Promise.all([
      writeFile(join(input, 'pages/index.vue'), page),
      writeFile(join(input, 'components/Child.vue'), child),
      ...(parent ? [writeFile(join(input, 'components/Parent.vue'), parent)] : [])
    ])
    const result = await new Vue3MiniprogramCompiler({ input, output, appId: 'touristappid' }).compile()
    expect(result.errors).toEqual([])
    return output
  }

  const childSfc = `<template><view>child</view></template>
<script setup>
import { onMounted, onUnmounted } from 'vue'
const emit = defineEmits(['phase'])
onMounted(() => emit('phase', 'child-mounted'))
onUnmounted(() => emit('phase', 'child-unmounted'))
</script>`

  it('首个子组件在页面初始化后发送事件；条件卸载和重建仍可用', async () => {
    const output = await compile(`<template>
  <button id="toggle" @click="toggle">toggle</button>
  <Child v-if="visible" @phase="record" />
  <view>{{ phases }}</view>
</template>
<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
import Child from '../components/Child.vue'
const visible = ref(true)
const phases = ref('')
function toggle() { visible.value = !visible.value }
function record(phase) { phases.value += phase + ';' }
onMounted(() => record('parent-mounted'))
onUnmounted(() => record('parent-unmounted'))
</script>`, childSfc)
    const modules = new Map()
    const page = await loadWeChatRegistration(output, 'pages/index', 'Page', modules)
    const child = await loadWeChatRegistration(output, 'components/Child', 'Component', modules)
    const host = createWeChatInstance(page.options)
    const createChild = () => {
      const instance = createWeChatInstance(child.options)
      instance.triggerEvent.mockImplementation((name, detail) => {
        dispatchWeChatEvent(host, page.wxml, 'child', name, detail)
      })
      return instance
    }

    const first = createChild()
    runWeChatLifecycle(first, 'attached')
    expect(first.triggerEvent).not.toHaveBeenCalled()
    runWeChatLifecycle(host, 'onLoad')
    runWeChatLifecycle(first, 'ready')
    runWeChatLifecycle(host, 'onReady')
    expect(host.data.phases).toBe('child-mounted;parent-mounted;')

    dispatchWeChatEvent(host, page.wxml, '#toggle', 'tap')
    expect(host.data.visible).toBe(false)
    runWeChatLifecycle(first, 'detached')
    dispatchWeChatEvent(host, page.wxml, '#toggle', 'tap')
    expect(host.data.visible).toBe(true)
    const second = createChild()
    runWeChatLifecycle(second, 'attached')
    runWeChatLifecycle(second, 'ready')
    expect(host.data.phases).toBe('child-mounted;parent-mounted;child-unmounted;child-mounted;')

    runWeChatLifecycle(second, 'detached')
    runWeChatLifecycle(host, 'onUnload')
    expect(host.data.phases).toBe('child-mounted;parent-mounted;child-unmounted;child-mounted;child-unmounted;parent-unmounted;')
  })

  it('嵌套组件按子到父挂载，即使原生父 ready 先到', async () => {
    const output = await compile('<template><view /></template>', childSfc, `<template><Child @phase="record" /></template>
<script setup>
import { ref, onMounted } from 'vue'
import Child from './Child.vue'
const phases = ref('')
function record(phase) { phases.value += phase + ';' }
onMounted(() => record('parent-mounted'))
</script>`)
    const modules = new Map()
    const parent = await loadWeChatRegistration(output, 'components/Parent', 'Component', modules)
    const child = await loadWeChatRegistration(output, 'components/Child', 'Component', modules)
    const owner = createWeChatInstance(parent.options)
    const createChild = (owner: ReturnType<typeof createWeChatInstance>) => {
      const instance = Object.assign(createWeChatInstance(child.options), { selectOwnerComponent: () => owner })
      instance.triggerEvent.mockImplementation((name, detail) => {
        dispatchWeChatEvent(owner, parent.wxml, 'child', name, detail)
      })
      return instance
    }
    const first = createChild(owner)
    const second = createChild(owner)
    runWeChatLifecycle(owner, 'attached')
    runWeChatLifecycle(first, 'attached')
    runWeChatLifecycle(second, 'attached')
    runWeChatLifecycle(owner, 'ready')
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(owner.data.phases).toBe('')

    runWeChatLifecycle(first, 'ready')
    runWeChatLifecycle(first, 'ready')
    expect(owner.data.phases).toBe('child-mounted;')
    runWeChatLifecycle(second, 'detached')
    runWeChatLifecycle(second, 'ready')
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(owner.data.phases).toBe('child-mounted;child-unmounted;parent-mounted;')
    expect(second.triggerEvent).toHaveBeenCalledTimes(1)

    const removedOwner = createWeChatInstance(parent.options)
    const removedChild = createChild(removedOwner)
    runWeChatLifecycle(removedOwner, 'attached')
    runWeChatLifecycle(removedChild, 'attached')
    runWeChatLifecycle(removedOwner, 'ready')
    runWeChatLifecycle(removedChild, 'detached')
    runWeChatLifecycle(removedOwner, 'detached')
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(removedOwner.data.phases).toBe('child-unmounted;')
  })
})
