/**
 * Vue 模板指令转换 - 端到端测试
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { createTestFile, removeTestFile, getTestDir, readTestFile } from '../setup.js'
import { join } from 'path'
import { createWeChatInstance, dispatchWeChatEvent, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'

describe('Vue 模板指令转换测试', () => {
  let compiler: Vue3MiniprogramCompiler
  let testFiles: string[] = []

  beforeEach(() => {
    compiler = new Vue3MiniprogramCompiler({
      input: getTestDir(),
      output: join(getTestDir(), 'output'),
      appId: 'test-app-id'
    })
  })

  afterEach(async () => {
    for (const file of testFiles) {
      await removeTestFile(file)
    }
    testFiles = []
  })

  it('lowers static object bindings and shallow loop aliases into native attributes and event data', async () => {
    const file = 'pages/static-bind-loop.vue'
    testFiles.push(file)
    const path = await createTestFile(file, `<template>
  <button v-for="({ id, label: title }, i) in rows" :key="id"
    id="old" v-bind="{ id: 'row', title, disabled: busy }" @tap="pick(id)">
    {{i}}: {{title}}<text v-for="title in labels">{{title}}</text>
  </button>
</template>
<script setup>
const rows = [{ id: 1, label: 'A' }]
const busy = false
const labels = ['B']
function pick(id) { console.log(id) }
</script>`)
    await compiler.compileFile(path)
    const wxml = await readTestFile('output/pages/static-bind-loop.wxml')
    expect(wxml).toMatch(/wx:for-item="(\w+)"[^>]*wx:key="id"/)
    const row = /wx:for-item="(\w+)"/.exec(wxml)![1]
    expect(wxml).toContain('id="{{\'row\'}}"')
    expect(wxml).not.toContain('id="old"')
    expect(wxml).toContain(`title="{{${row}.label}}"`)
    expect(wxml).toContain('disabled="{{busy}}"')
    expect(wxml).toContain(`{{${row}.label}}`)
    expect(wxml).toContain(`{{${row}.id}}`)
    expect(wxml).toContain('{{title}}')
  })

  it('merges static style and object v-bind style in source order', async () => {
    const file = 'pages/static-bind-style.vue'
    testFiles.push(file)
    const path = await createTestFile(file, `<template>
  <view style="color: red" v-bind="{ style: { width: '1px' } }">first</view>
  <view v-bind="{ style: { width: '1px' } }" style="color: red">second</view>
  <view style="color: red" v-bind="{ style: 'color: blue' }">string style spread wins</view>
  <view style="color: red" v-bind="{ style: makeStyle() }">unsupported style</view>
  <view v-bind="{ style: { width: id + 'px' } }" style="color: red">dynamic width</view>
</template>
<script setup>
import { ref } from 'vue'
const id = ref(1)
</script>`)
    const warnings: NonNullable<Parameters<typeof compiler.compileFile>[1]> = []
    await compiler.compileFile(path, warnings)
    const wxml = await readTestFile('output/pages/static-bind-style.wxml')
    expect(wxml).toMatch(/style="color:\s*red;\s*width:\s*1px;?">first/)
    expect(wxml).toMatch(/style="width:\s*1px;\s*color:\s*red;?">second/)
    expect(wxml).toMatch(/style="color:\s*blue;?">string style spread wins/)
    expect(wxml).toContain(`style="{{fmpBindings.styles([1, [[2, [['width', id + 'px']]], [0, 'color: red']]], true)}}">dynamic width`)
    expect(warnings.filter(warning => warning.message.includes('non-native WXML expression'))).toEqual([
      expect.objectContaining({ line: 5, message: '模板降级: non-native WXML expression' })
    ])
  })

  it.each([
    ['<view v-show="true" v-bind="{ hidden: true }" />', 'v-show'],
    ['<view v-bind="{ [key]: value }" />', 'v-bind'],
    ['<view v-for="({ id = 0 }) in rows">{{id}}</view>', 'v-for']
  ])('rejects unsupported static lowering at the SFC source line: %s', async (markup, directive) => {
    const file = 'pages/unsupported-lowering.vue'
    testFiles.push(file)
    const path = await createTestFile(file, `<!-- probe -->
<template>
  ${markup}
</template>
<script setup>
const key = 'title', value = 'Hi', rows = []
</script>`)
    await expect(compiler.compileFile(path)).rejects.toThrow(new RegExp(`unsupported-lowering\\.vue:3:.*${directive}`))
  })

  it('combines inline Vue listeners with v-model and runs once and prevent handlers', async () => {
    const path = await createTestFile('pages/event-probe.vue', `<template>
<view>
  <input id="field" v-model="text" @input="inputs++" />
  <button id="toggle" @click.stop="shown = !shown">toggle</button>
  <button id="once" @click.once="count">once</button>
  <button id="prevent" @click.prevent="count">prevent</button>
</view>
</template>
<script setup>
import { ref } from 'vue'
const text = ref('')
const inputs = ref(0)
const shown = ref(false)
const countValue = ref(0)
function count() { countValue.value++ }
</script>`)
    testFiles.push('pages/event-probe.vue')
    const warnings: NonNullable<Parameters<typeof compiler.compileFile>[1]> = []
    await compiler.compileFile(path, warnings)
    const { options, wxml } = await loadWeChatRegistration(join(getTestDir(), 'output'), 'pages/event-probe', 'Page')
    expect(wxml.match(/\bbind:?input=/g)).toHaveLength(1)
    expect(wxml).toContain('catch:tap=')
    expect(warnings).toContainEqual(expect.objectContaining({ line: 6, message: expect.stringContaining('preventDefault') }))
    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    dispatchWeChatEvent(instance, wxml, '#field', 'input', { value: 'Ada' })
    dispatchWeChatEvent(instance, wxml, '#toggle', 'tap')
    dispatchWeChatEvent(instance, wxml, '#once', 'tap')
    dispatchWeChatEvent(instance, wxml, '#once', 'tap')
    dispatchWeChatEvent(instance, wxml, '#prevent', 'tap')
    expect(instance.data).toMatchObject({ text: 'Ada', inputs: 1, shown: true, countValue: 2 })
  })

  it('输出静态事件、可解析的字面量参数和原生 rich-text，并标注不等价的指令', async () => {
    const path = await createTestFile('components/NativeTemplateContract.vue', `<template>
  <view>
    <view v-html="markup" :['id']="nodeId" :[attribute]="nodeId" />
    <view @['click']="open()" />
    <view @click.stop="open" />
    <view @click.capture="open" />
    <view @click.capture.stop="open" />
    <view @click.prevent.self.once.passive="open" @[event]="open" />
    <view @keyup.enter="open" v-bind="attributes" v-on="listeners" />
    <view @tap="open(format(nodeId))" />
  </view>
</template>
<script setup>
const markup = '<b>Hi</b>'
const nodeId = 'native'
const open = () => {}
</script>`)
    testFiles.push('components/NativeTemplateContract.vue')

    await compiler.compileFile(path)
    await compiler.refreshProjectOutputs()

    const wxml = await readTestFile('output/components/NativeTemplateContract.wxml')
    const js = await readTestFile('output/components/NativeTemplateContract.js')
    expect(wxml).toContain('<view id="{{nodeId}}"><rich-text nodes="{{markup}}"></rich-text></view>')
    expect(wxml).toContain('<view bind:tap="open"></view>')
    expect(wxml).toContain('<view catch:tap="open"></view>')
    expect(wxml).toContain('<view capture-bind:tap="open"></view>')
    expect(wxml).toContain('<view capture-catch:tap="open"></view>')
    expect(wxml).not.toMatch(/attribute=|bind:event|bind:keyup|="open\(\)"/)
    expect(wxml.match(/(?:bind|catch):tap="open"/g)).toHaveLength(4)
    for (const capability of [
      'dynamic v-bind argument', 'dynamic v-on argument',
      'v-on.prevent', 'v-on.self', 'v-on.once', 'v-on.passive', 'v-on.enter',
      'v-bind object spread', 'v-on object spread', 'complex v-on handler'
    ]) {
      expect(js).toContain(capability)
    }
  })

  describe('条件渲染指令', () => {
    it('应该正确转换 v-if、v-else-if、v-else 指令', async () => {
      const vueContent = `<template>
  <view class="container">
    <view v-if="status === 'loading'" class="loading">
      <text>加载中...</text>
    </view>
    
    <view v-else-if="status === 'error'" class="error">
      <text>加载失败</text>
    </view>
    
    <view v-else-if="status === 'empty'" class="empty">
      <text>暂无数据</text>
    </view>
    
    <view v-else class="content">
      <text>{{ content }}</text>
    </view>
    
    <button v-show="showButton" @tap="handleClick">
      点击按钮
    </button>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'

const status = ref<'loading' | 'error' | 'empty' | 'success'>('loading')
const content = ref('Hello World')
const showButton = ref(true)

const handleClick = () => {
  console.log('Button clicked')
}
</script>

<style scoped>
.container { padding: 20rpx; }
.loading { color: #999; }
.error { color: #ff0000; }
.empty { color: #666; }
.content { color: #333; }
</style>`

      const filePath = await createTestFile('components/ConditionalRender.vue', vueContent)
      testFiles.push('components/ConditionalRender.vue')

      await compiler.compileFile(filePath)

      // 验证 WXML 中的条件渲染转换
      const wxmlContent = await readTestFile('output/components/ConditionalRender.wxml')
      
      // v-if 转换为 wx:if
      expect(wxmlContent).toContain('wx:if="{{status === \'loading\'}}"')
      
      // v-else-if 转换为 wx:elif
      expect(wxmlContent).toContain('wx:elif="{{status === \'error\'}}"')
      expect(wxmlContent).toContain('wx:elif="{{status === \'empty\'}}"')
      
      // v-else 转换为 wx:else
      expect(wxmlContent).toContain('wx:else')
      
      // v-show 转换为 hidden
      expect(wxmlContent).toContain('hidden="{{!(showButton)}}"')
      
      // 验证插值表达式
      expect(wxmlContent).toContain('{{content}}')
    })
  })

  describe('列表渲染指令', () => {
    it('应该正确转换 v-for 指令', async () => {
      const vueContent = `<template>
  <view class="list-container">
    <!-- 基础列表渲染 -->
    <view v-for="item in items" :key="item.id" class="item">
      <text>{{ item.name }}</text>
    </view>
    
    <!-- 带索引的列表渲染 -->
    <view v-for="(user, index) in users" :key="user.id" class="user-item">
      <text>{{ index + 1 }}. {{ user.name }} ({{ user.age }}岁)</text>
    </view>
    
    <!-- 对象遍历 -->
    <view v-for="(value, key) in userInfo" :key="key" class="info-item">
      <text>{{ key }}: {{ value }}</text>
    </view>
    
    <!-- 数字遍历 -->
    <view v-for="n in 5" :key="n" class="number-item">
      <text>数字: {{ n }}</text>
    </view>
  </view>
</template>

<script setup lang="ts">
import { ref, reactive } from 'vue'

const items = ref([
  { id: 1, name: '项目1' },
  { id: 2, name: '项目2' },
  { id: 3, name: '项目3' }
])

const users = ref([
  { id: 1, name: '张三', age: 25 },
  { id: 2, name: '李四', age: 30 }
])

const userInfo = reactive({
  name: '王五',
  age: 28,
  city: '北京'
})
</script>

<style scoped>
.list-container { padding: 20rpx; }
.item, .user-item, .info-item, .number-item {
  padding: 10rpx;
  margin-bottom: 10rpx;
  background: #f5f5f5;
}
</style>`

      const filePath = await createTestFile('components/ListRender.vue', vueContent)
      testFiles.push('components/ListRender.vue')

      await compiler.compileFile(filePath)

      // 验证 WXML 中的列表渲染转换
      const wxmlContent = await readTestFile('output/components/ListRender.wxml')
      
      // 基础 v-for 转换
      expect(wxmlContent).toContain('wx:for="{{items}}"')
      expect(wxmlContent).toContain('wx:for-item="item"')
      expect(wxmlContent).toContain('wx:key="id"')
      
      // 带索引的 v-for 转换
      expect(wxmlContent).toContain('wx:for="{{users}}"')
      expect(wxmlContent).toContain('wx:for-item="user"')
      expect(wxmlContent).toContain('wx:for-index="index"')
      
      // 对象枚举无法直接用 WXML 循环表示。
      expect(wxmlContent).not.toContain('wx:for="{{userInfo}}"')
      const js = await readTestFile('output/components/ListRender.js')
      expect(js).toContain('v-for object enumeration')
      
      // 数字遍历转换
      expect(wxmlContent).toContain('wx:for="{{wxsH.range(5)}}"')
      expect(wxmlContent).toContain('<wxs src="../helpers.wxs" module="wxsH" />')
      expect(wxmlContent).toContain('wx:key="*this"')
      expect(wxmlContent).toContain('wx:for-item="n"')
      
      // 验证插值表达式
      expect(wxmlContent).toContain('{{item.name}}')
      expect(wxmlContent).toContain('{{index + 1}}')
      expect(wxmlContent).toContain('{{user.name}}')
      expect(wxmlContent).not.toContain('{{value}}')
      expect(wxmlContent).not.toContain('{{key}}')
      await compiler.refreshProjectOutputs()
      expect(await readTestFile('output/helpers.wxs')).toContain('range: range')
    })
  })

  it('写出嵌套列表的原生 key、复合样式和受限表达式', async () => {
    const path = await createTestFile('components/NativeBindings.vue', `<template>
  <view>
    <view v-for="(row, rowIndex) in rows" :key="row.id">
      <view v-for="child in row.children" :key="child.meta.id">
        {{ rowIndex }}: {{ child.name }}
      </view>
    </view>
    <view :class="['base', { active: visible, offline: !visible }]"
      :style="[{ fontWeight: visible ? 600 : 400 }, ['padding: 4rpx', { color }]]">
      {{ visible ? label : 'offline' }}
      {{ formatLabel(label) }}
      {{ missing?.name }}
      {{ helper.label(label) }}
    </view>
    <wxs module="helper">module.exports = { label: function (value) { return value } }</wxs>
  </view>
</template>
<script setup>
const rows = []
const visible = true
const label = 'native'
const color = '#000'
</script>`)
    testFiles.push('components/NativeBindings.vue')

    await compiler.compileFile(path)
    await compiler.refreshProjectOutputs()

    const wxml = await readTestFile('output/components/NativeBindings.wxml')
    const js = await readTestFile('output/components/NativeBindings.js')
    expect(wxml).toContain('wx:for="{{rows}}" wx:for-item="row" wx:for-index="rowIndex" wx:key="id"')
    expect(wxml).toMatch(/wx:for="\{\{row\.children\}\}" wx:for-item="child" wx:for-index="__fmpIndex\d+"/)
    expect(wxml).not.toContain('wx:key="child.meta.id"')
    expect(wxml).toContain('{{rowIndex}}')
    expect(wxml).toContain("'base' || ''")
    expect(wxml).toContain("visible ? 'active' : ''")
    expect(wxml).toContain("!visible ? 'offline' : ''")
    expect(wxml).toContain('style="font-weight: {{visible ? 600 : 400}}; padding: 4rpx; color: {{color}};"')
    expect(wxml).toContain("{{visible ? label : 'offline'}}")
    expect(wxml).toContain('{{helper.label(label)}}')
    expect(wxml.match(/\{\{null\}\}/g)).toHaveLength(2)
    expect(wxml).not.toMatch(/formatLabel\(|missing\?\./)
    expect(js).toContain('non-native v-for key')
    expect(js).toContain('non-native WXML expression')
  })

  describe('双向绑定指令', () => {
    it('应该正确转换 v-model 指令', async () => {
      const vueContent = `<template>
  <view class="form-container">
    <!-- 文本输入 -->
    <input v-model="username" placeholder="用户名" class="input" />
    
    <!-- 数字输入 -->
    <input v-model.number="age" type="number" placeholder="年龄" class="input" />
    
    <!-- 去除空格 -->
    <input v-model.trim="email" placeholder="邮箱" class="input" />
    
    <!-- 文本域 -->
    <textarea v-model="description" placeholder="描述" class="textarea"></textarea>
    
    <!-- 单选框 -->
    <radio-group v-model="gender">
      <label><radio value="male" />男</label>
      <label><radio value="female" />女</label>
    </radio-group>
    
    <!-- 复选框 -->
    <checkbox-group v-model="hobbies">
      <label><checkbox value="reading" />阅读</label>
      <label><checkbox value="music" />音乐</label>
      <label><checkbox value="sports" />运动</label>
    </checkbox-group>
    
    <!-- 选择器 -->
    <picker v-model="city" :range="cities" class="picker">
      <text>选择城市: {{ cities[city] || '请选择' }}</text>
    </picker>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'

const username = ref('')
const age = ref(0)
const email = ref('')
const description = ref('')
const gender = ref('male')
const hobbies = ref<string[]>([])
const city = ref(0)

const cities = ref(['北京', '上海', '广州', '深圳'])
</script>

<style scoped>
.form-container { padding: 20rpx; }
.input, .textarea, .picker {
  width: 100%;
  padding: 20rpx;
  margin-bottom: 20rpx;
  border: 1rpx solid #ddd;
  border-radius: 8rpx;
}
</style>`

      const filePath = await createTestFile('components/FormBinding.vue', vueContent)
      testFiles.push('components/FormBinding.vue')

      await compiler.compileFile(filePath)

      // 验证 WXML 中的双向绑定转换
      const wxmlContent = await readTestFile('output/components/FormBinding.wxml')
      
      // 基础 v-model 转换
      expect(wxmlContent).toContain('value="{{username}}"')
      expect(wxmlContent).toContain('bindinput="_handleInput_username"')
      
      // v-model.number 转换
      expect(wxmlContent).toContain('value="{{age}}"')
      expect(wxmlContent).toContain('bindinput="_handleNumberInput_age"')
      
      // v-model.trim 转换
      expect(wxmlContent).toContain('value="{{_fmpTrim_1 && _fmpTrim_1.trimmed === email ? _fmpTrim_1.raw : email}}"')
      expect(wxmlContent).toContain('bindinput="_handleTrimInput_email"')
      expect(wxmlContent).toContain('bindblur="_handleTrimBlur_email"')
      
      // textarea v-model 转换
      expect(wxmlContent).toContain('value="{{description}}"')
      expect(wxmlContent).toContain('bindinput="_handleInput_description"')
      
      // radio-group v-model 转换
      expect(wxmlContent).toContain('value="{{gender}}"')
      expect(wxmlContent).toContain('bindchange="_handleRadio_gender"')
      
      // checkbox-group v-model 转换
      expect(wxmlContent).toContain('value="{{hobbies}}"')
      expect(wxmlContent).toContain('bindchange="_handleCheckbox_hobbies"')
      
      // picker v-model 转换
      expect(wxmlContent).toContain('value="{{city}}"')
      expect(wxmlContent).toContain('bindchange="_handlePicker_city"')

      // 验证生成的 JS 文件包含处理方法
      const jsContent = await readTestFile('output/components/FormBinding.js')
      expect(jsContent).toContain('_handleInput_username')
      expect(jsContent).toContain('_handleNumberInput_age')
      expect(jsContent).toContain('_handleTrimInput_email')
      expect(jsContent).toContain('_handleRadio_gender')
      expect(jsContent).toContain('_handleCheckbox_hobbies')
      expect(jsContent).toContain('_handlePicker_city')
    })
  })

  describe('生命周期转换', () => {
    it('应该把页面 onMounted/onUnmounted 转换为小程序页面生命周期', async () => {
      const vueContent = `<template>
  <view class="lifecycle-page">{{ count }}</view>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'

const count = ref(0)

onMounted(() => {
  console.log('page mounted')
  count.value++
})

onUnmounted(() => {
  console.log('page unmounted')
})
</script>`

      const filePath = await createTestFile('pages/LifecyclePage.vue', vueContent)
      testFiles.push('pages/LifecyclePage.vue')

      await compiler.compileFile(filePath)

      const jsContent = await readTestFile('output/pages/LifecyclePage.js')

      expect(jsContent).toContain('onReady: function()')
      expect(jsContent).toContain("console.log('page mounted')")
      expect(jsContent).toContain('count.value++')
      expect(jsContent).toContain('onUnload: function()')
      expect(jsContent).toContain("console.log('page unmounted')")
    })

    it('应该把组件 onMounted/onUnmounted 转换为组件 lifetimes', async () => {
      const vueContent = `<template>
  <view class="lifecycle-widget">{{ ready }}</view>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'

const ready = ref(false)

onMounted(() => {
  console.log('component mounted')
  ready.value = true
})

onUnmounted(() => {
  console.log('component unmounted')
})
</script>`

      const filePath = await createTestFile('components/LifecycleWidget.vue', vueContent)
      testFiles.push('components/LifecycleWidget.vue')

      await compiler.compileFile(filePath)

      const jsContent = await readTestFile('output/components/LifecycleWidget.js')

      expect(jsContent).toContain('lifetimes:')
      expect(jsContent).toContain('ready: function()')
      expect(jsContent).toContain("console.log('component mounted')")
      expect(jsContent).toContain('ready.value = true')
      expect(jsContent).toContain('detached: function()')
      expect(jsContent).toContain("console.log('component unmounted')")
    })
  })
})
