/**
 * 样式转换 - 端到端测试
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { createCompiler } from '@/index.js'
import { createTestFile, removeTestFile, getTestDir, readTestFile } from '../setup.js'
import { join } from 'path'

describe('样式转换测试', () => {
  let compiler: Vue3MiniprogramCompiler
  let testFiles: string[] = []

  beforeEach(() => {
    compiler = new Vue3MiniprogramCompiler({
      input: getTestDir(),
      output: join(getTestDir(), 'output'),
      appId: 'test-app-id',
      features: {
        scss: true,
        scriptSetup: true,
        typescript: true,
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

  it('preserves inherited root tokens and binds scoped CSS to Vue reactive data', async () => {
    const app = await createTestFile('css-probe/app.vue', '<template><view /></template><style>:root { --brand: #b21e53; }</style>')
    const source = await createTestFile('css-probe/pages/index.vue', `<template>
  <view class="root" style="padding: 10px">
    <text class="inner">CSS binding</text>
  </view>
</template>
<script setup>
import { ref } from 'vue'
const tone = ref('#1e58b2')
</script>
<style scoped>
.root { border: 1px solid var(--brand); }
.root :deep(.inner) { color: v-bind(tone); }
</style>`)
    testFiles.push('css-probe/app.vue', 'css-probe/pages/index.vue')
    const probeCompiler = new Vue3MiniprogramCompiler({
      input: join(getTestDir(), 'css-probe'), output: join(getTestDir(), 'css-probe-out')
    })
    await probeCompiler.compileFile(app)
    await probeCompiler.compileFile(source)
    await probeCompiler.refreshProjectOutputs()
    expect(await readTestFile('css-probe-out/app.wxss')).toMatch(/page\s*\{\s*--brand:\s*#b21e53;/)
    const wxss = await readTestFile('css-probe-out/pages/index.wxss')
    expect(wxss).toContain('1px solid var(--brand)')
    const variable = wxss.match(/\.root\.fmp-scope-\w+ \.inner\s*\{\s*color:\s*var\((--fmp-css-[\w-]+)\)/)?.[1]
    expect(variable, wxss).toBeDefined()
    const wxml = await readTestFile('css-probe-out/pages/index.wxml')
    expect(wxml).toContain(`style="${variable}:{{tone}}; padding: 10px"`)
    expect(wxml).toMatch(/class="root fmp-scope-\w+"/)
  })

  it('keeps calc expressions intact and converts only px dimensions when opting in through the public API', async () => {
    const source = await createTestFile('components/CalcTest.vue', `<template><view class="calc" /></template>
<script setup>const amount = 3</script>
<style>
.calc {
  width: calc(100% - 10px);
  height: calc(1px + 2px);
  min-width: calc(var(--w, 1vw) * 1px);
  max-width: calc(v-bind(amount) * .5px);
  padding: 10px 10PX 10Px;
  margin: calc(10px + 10PX);
}
</style>`)
    testFiles.push('components/CalcTest.vue')
    for (const pxToRpx of [false, true]) {
      const instance = createCompiler({ input: getTestDir(), output: join(getTestDir(), 'output'), css: { pxToRpx } })
      await instance.compileFile(source)
      const wxss = await readTestFile('output/components/CalcTest.wxss')
      expect(wxss).toContain(pxToRpx ? 'calc(100% - 20rpx)' : 'calc(100% - 10px)')
      expect(wxss).toContain(pxToRpx ? 'calc(2rpx + 4rpx)' : 'calc(1px + 2px)')
      expect(wxss).toContain(pxToRpx ? 'calc(var(--w, 1vw) * 2rpx)' : 'calc(var(--w, 1vw) * 1px)')
      expect(wxss).toMatch(pxToRpx
        ? /calc\(var\(--fmp-css-[\w-]+\) \* 1rpx\)/
        : /calc\(var\(--fmp-css-[\w-]+\) \* \.5px\)/)
      expect(wxss).toContain(pxToRpx ? 'padding: 20rpx 10PX 10Px' : 'padding: 10px 10PX 10Px')
      expect(wxss).toContain(pxToRpx ? 'margin: calc(20rpx + 10PX)' : 'margin: calc(10px + 10PX)')
    }
  })

  it('opens compiler-owned children to scoped deep styles, leaving unrelated children isolated', async () => {
    const files = {
      'pages/index.vue': `<template><view><view class="target"><Local /><Other /><NativeCard /></view><Outside /></view></template>
<script setup>
import Local from '../components/Local.vue'
import Other from '../components/Other.vue'
import Outside from '../components/Outside.vue'
</script>
<style scoped>
.target :deep(.inner) { color: green; }
.target :deep(.grand) { color: red; }
</style>`,
      'components/Local.vue': `<script setup>
import Nested from './Nested.vue'
import GrandTarget from './GrandTarget.vue'
</script>
<template><view><text class="inner">Child</text><Nested /><GrandTarget /></view></template>
<style scoped>
:deep(.local) { color: blue; }
</style>`,
      'components/Other.vue': '<template><text>Unrelated</text></template>',
      'components/Outside.vue': '<template><text class="inner">Outside the anchor</text></template>',
      'components/Nested.vue': '<template><text class="local">Component-only target</text></template>',
      'components/GrandTarget.vue': '<template><text class="grand">Page grandchild target</text></template>',
      'components/NativeCard.js': 'Component({})',
      'components/NativeCard.wxml': '<view />'
    }
    for (const [file, content] of Object.entries(files)) {
      const path = `deep-probe/${file}`
      await createTestFile(path, content)
      testFiles.push(path)
    }
    const input = join(getTestDir(), 'deep-probe')
    const probe = new Vue3MiniprogramCompiler({ input, output: join(getTestDir(), 'deep-probe-out') })
    const result = await probe.compile()
    expect(result.errors).toEqual([])
    expect(JSON.parse(await readTestFile('deep-probe-out/components/Local.json')).styleIsolation).toBe('apply-shared')
    expect(JSON.parse(await readTestFile('deep-probe-out/components/Other.json')).styleIsolation).toBe('isolated')
    expect(JSON.parse(await readTestFile('deep-probe-out/components/Outside.json')).styleIsolation).toBe('isolated')
    expect(JSON.parse(await readTestFile('deep-probe-out/components/Nested.json')).styleIsolation).toBe('isolated')
    expect(JSON.parse(await readTestFile('deep-probe-out/components/GrandTarget.json')).styleIsolation).toBe('apply-shared')
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: join(input, 'pages/index.vue'), line: 8, message: expect.stringMatching(/:deep\(\).*native-card/)
    }))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: join(input, 'components/Local.vue'), line: 7, message: expect.stringMatching(/组件中的 :deep\(\).*nested/)
    }))
  })

  describe('SCSS 到 WXSS 转换', () => {
    it('应该正确转换 SCSS 语法为 WXSS', async () => {
      const vueContent = `<template>
  <view class="container">
    <view class="header">
      <text class="title">标题</text>
      <text class="subtitle">副标题</text>
    </view>
    
    <view class="content">
      <view class="card primary">
        <text class="card-title">主要卡片</text>
      </view>
      
      <view class="card secondary">
        <text class="card-title">次要卡片</text>
      </view>
    </view>
    
    <view class="footer">
      <button class="btn btn-primary">主按钮</button>
      <button class="btn btn-secondary">次按钮</button>
    </view>
  </view>
</template>

<script setup lang="ts">
// 简单的组件逻辑
const title = '样式测试组件'
</script>

<style lang="scss" scoped>
@use 'sass:color';

// SCSS 变量
$primary-color: #007bff;
$secondary-color: #6c757d;
$border-radius: 8rpx;
$spacing: 20rpx;

// SCSS 混入
@mixin flex-center {
  display: flex;
  align-items: center;
  justify-content: center;
}

@mixin card-style($bg-color: #fff) {
  background: $bg-color;
  border-radius: $border-radius;
  padding: $spacing;
  margin-bottom: $spacing;
  box-shadow: 0 2rpx 8rpx rgba(0, 0, 0, 0.1);
}

.container {
  padding: $spacing;
  background: #f5f5f5;
  min-height: 100vh;
  
  .header {
    @include flex-center;
    flex-direction: column;
    background: $primary-color;
    color: white;
    padding: 40rpx $spacing;
    margin-bottom: $spacing;
    border-radius: $border-radius;
    
    .title {
      font-size: 36rpx;
      font-weight: bold;
      margin-bottom: 10rpx;
    }
    
    .subtitle {
      font-size: 28rpx;
      opacity: 0.8;
    }
  }
  
  .content {
    .card {
      @include card-style;
      
      &.primary {
        border-left: 4rpx solid $primary-color;
      }
      
      &.secondary {
        border-left: 4rpx solid $secondary-color;
      }
      
      .card-title {
        font-size: 32rpx;
        font-weight: 500;
        color: #333;
      }
    }
  }
  
  .footer {
    @include flex-center;
    gap: $spacing;
    margin-top: 40rpx;
    
    .btn {
      padding: 20rpx 40rpx;
      border-radius: $border-radius;
      border: none;
      font-size: 28rpx;
      color: white;
      
      &.btn-primary {
        background: $primary-color;
        
        &:hover {
          background: color.adjust($primary-color, $lightness: -10%);
        }
      }
      
      &.btn-secondary {
        background: $secondary-color;
        
        &:hover {
          background: color.adjust($secondary-color, $lightness: -10%);
        }
      }
    }
  }
}

// 响应式设计
@media (max-width: 750rpx) {
  .container {
    .footer {
      flex-direction: column;
      
      .btn {
        width: 100%;
      }
    }
  }
}
</style>`

      const filePath = await createTestFile('components/StyleTest.vue', vueContent)
      testFiles.push('components/StyleTest.vue')

      await compiler.compileFile(filePath)

      // 验证生成的 WXSS 文件
      const wxssContent = await readTestFile('output/components/StyleTest.wxss')

      // 验证 SCSS 变量被正确替换
      expect(wxssContent).toContain('#007bff') // $primary-color
      expect(wxssContent).toContain('#6c757d') // $secondary-color
      expect(wxssContent).toContain('8rpx') // $border-radius
      expect(wxssContent).toContain('20rpx') // $spacing

      // 验证 SCSS 嵌套被正确展开
      expect(wxssContent).toContain('.container')
      expect(wxssContent).toContain('.container .header')
      expect(wxssContent).toContain('.container .header .title')
      expect(wxssContent).toContain('.container .header .subtitle')
      expect(wxssContent).toContain('.container .content .card')
      expect(wxssContent).toContain('.container .content .card.primary')
      expect(wxssContent).toContain('.container .content .card.secondary')
      expect(wxssContent).toContain('.container .footer .btn')

      // 验证 SCSS 混入被正确展开
      expect(wxssContent).toContain('display: flex')
      expect(wxssContent).toContain('align-items: center')
      expect(wxssContent).toContain('justify-content: center')
      expect(wxssContent).toContain('background: #fff') // card-style mixin
      expect(wxssContent).toContain('border-radius: 8rpx')

      // 验证不支持的特性被移除
      expect(wxssContent).not.toContain('box-shadow') // 小程序不支持
      expect(wxssContent).not.toContain(':hover') // 小程序不支持
      expect(wxssContent).not.toContain('@media') // 小程序不支持
      expect(wxssContent).not.toContain('darken(') // SCSS 函数应该被处理

      // 验证 SCSS 语法被清理
      expect(wxssContent).not.toContain('$') // 变量符号
      expect(wxssContent).not.toContain('@mixin') // 混入定义
      expect(wxssContent).not.toContain('@include') // 混入调用
      expect(wxssContent).not.toContain('&') // 父选择器引用
    })

    it('支持缩进式 <style lang="sass"> 与跨文件 @use partial 导入（不破坏含 $ 的样式值）', async () => {
      await createTestFile('components/_tokens.scss', `
$brand-accent: #18a058;
$price-prefix: 'price-$1';
`)
      const sassSfc = `<template>
  <view class="sass-box"><text class="badge">Sass</text></view>
</template>
<style lang="sass" scoped>
$pad: 16rpx

.sass-box
  padding: $pad
  .badge
    color: #2080f0
</style>`
      const partialSfc = `<template>
  <view class="token-box" />
</template>
<style lang="scss" scoped>
@use './tokens' as tokens;

.token-box {
  color: tokens.$brand-accent;
  content: tokens.$price-prefix;
}
</style>`
      const sassPath = await createTestFile('components/IndentedSass.vue', sassSfc)
      const partialPath = await createTestFile('components/PartialUse.vue', partialSfc)
      testFiles.push('components/_tokens.scss', 'components/IndentedSass.vue', 'components/PartialUse.vue')

      await compiler.compileFile(sassPath)
      await compiler.compileFile(partialPath)

      const sassWxss = await readTestFile('output/components/IndentedSass.wxss')
      expect(sassWxss).toContain('padding: 16rpx')
      expect(sassWxss).toContain('color: #2080f0')

      const partialWxss = await readTestFile('output/components/PartialUse.wxss')
      expect(partialWxss).toContain('color: #18a058')
      expect(partialWxss).toContain('price-$1')
    })
  })

  describe('单位转换', () => {
    it('应该正确转换 CSS 单位为小程序单位', async () => {
      const vueContent = `<template>
  <view class="unit-test">
    <text>单位转换测试</text>
  </view>
</template>

<script setup lang="ts">
// 单位转换测试组件
</script>

<style scoped>
.unit-test {
  /* px 单位转换 */
  width: 100px;
  height: 200px;
  padding: 10px 20px;
  margin: 5px;
  
  /* rem 单位转换 (假设 1rem = 16px) */
  font-size: 1rem;
  line-height: 1.5rem;
  
  /* em 单位转换 (假设 1em = 16px) */
  border-width: 0.125em;
  
  /* vh/vw 单位转换 */
  min-height: 50vh;
  max-width: 80vw;
  
  /* 百分比保持不变 */
  width: 50%;
  
  /* rpx 单位保持不变 */
  border-radius: 10rpx;
  
  /* 其他单位保持不变 */
  opacity: 0.8;
  z-index: 100;
}
</style>`

      const filePath = await createTestFile('components/UnitTest.vue', vueContent)
      testFiles.push('components/UnitTest.vue')

      await compiler.compileFile(filePath)

      const defaultWxss = await readTestFile('output/components/UnitTest.wxss')
      expect(defaultWxss).toContain('width: 100px')
      expect(defaultWxss).toContain('padding: 10px 20px')
      expect(defaultWxss).toContain('border-radius: 10rpx')

      const configPath = 'vue3mp.config.json'
      await createTestFile(configPath, JSON.stringify({ css: { pxToRpx: true } }))
      testFiles.push(configPath)
      const responsiveCompiler = new Vue3MiniprogramCompiler({
        input: getTestDir(), output: join(getTestDir(), 'output')
      })
      await responsiveCompiler.compileFile(filePath)

      // 验证生成的 WXSS 文件中的单位转换
      const wxssContent = await readTestFile('output/components/UnitTest.wxss')

      // px 转 rpx (1px = 2rpx)
      expect(wxssContent).toContain('width: 200rpx') // 100px -> 200rpx
      expect(wxssContent).toContain('height: 400rpx') // 200px -> 400rpx
      expect(wxssContent).toContain('padding: 20rpx 40rpx') // 10px 20px -> 20rpx 40rpx
      expect(wxssContent).toContain('margin: 10rpx') // 5px -> 10rpx

      // rem 转 rpx (1rem = 16px = 32rpx)
      expect(wxssContent).toContain('font-size: 32rpx') // 1rem -> 32rpx
      expect(wxssContent).toContain('line-height: 48rpx') // 1.5rem -> 48rpx

      // em 转 rpx (1em = 16px = 32rpx)
      expect(wxssContent).toContain('border-width: 4rpx') // 0.125em -> 4rpx

      // vh 转 rpx (假设屏幕高度 667px)
      expect(wxssContent).toContain('min-height: 667rpx') // 50vh -> 667rpx

      // vw 转 rpx (假设屏幕宽度 375px)
      expect(wxssContent).toContain('max-width: 600rpx') // 80vw -> 600rpx

      // 百分比保持不变
      expect(wxssContent).toContain('width: 50%')

      // rpx 保持不变
      expect(wxssContent).toContain('border-radius: 10rpx')

      // 无单位数值保持不变
      expect(wxssContent).toContain('opacity: 0.8')
      expect(wxssContent).toContain('z-index: 100')
    })
  })

  describe('作用域样式', () => {
    it('应该正确处理 scoped 样式', async () => {
      const vueContent = `<template>
  <view class="scoped-component">
    <text class="title">作用域样式测试</text>
    <view class="content">
      <text class="text">内容文本</text>
    </view>
  </view>
</template>

<script setup lang="ts">
// 作用域样式测试
</script>

<style scoped>
.scoped-component {
  padding: 20rpx;
  background: #f5f5f5;
}

.title {
  font-size: 32rpx;
  font-weight: bold;
  color: #333;
}

.content {
  margin-top: 20rpx;
}

.text {
  color: #666;
  line-height: 1.5;
}
</style>`

      const filePath = await createTestFile('components/ScopedTest.vue', vueContent)
      testFiles.push('components/ScopedTest.vue')

      await compiler.compileFile(filePath)

      // 验证生成的 WXML 包含作用域属性
      const wxmlContent = await readTestFile('output/components/ScopedTest.wxml')
      expect(wxmlContent).toMatch(/data-v-[a-z0-9]{6}/) // 作用域属性

      // 验证生成的 WXSS 包含作用域选择器
      const wxssContent = await readTestFile('output/components/ScopedTest.wxss')
      expect(wxssContent).toMatch(/\.scoped-component\[data-v-[a-z0-9]{6}\]/)
      expect(wxssContent).toMatch(/\.title\[data-v-[a-z0-9]{6}\]/)
      expect(wxssContent).toMatch(/\.content\[data-v-[a-z0-9]{6}\]/)
      expect(wxssContent).toMatch(/\.text\[data-v-[a-z0-9]{6}\]/)
    })

    it('scoped 组件样式里的 :host 保持原样，注释也不能把它改成 [data-v]:host', async () => {
      const vueContent = `<template>
  <view class="host-fill">满宽</view>
</template>
<style scoped>
/* 自定义组件默认按内容收缩 */
:host { display: block; width: 100%; }
.host-fill { width: 100%; }
</style>`

      const filePath = await createTestFile('components/HostFill.vue', vueContent)
      testFiles.push('components/HostFill.vue')

      await compiler.compileFile(filePath)

      const wxssContent = await readTestFile('output/components/HostFill.wxss')
      expect(wxssContent).toMatch(/:host\s*\{\s*display:\s*block;\s*width:\s*100%;\s*\}/)
      expect(wxssContent).not.toMatch(/\[data-v-[a-z0-9]{6}\]:host/)
      expect(wxssContent).toMatch(/\.host-fill\[data-v-[a-z0-9]{6}\]/)
    })
  })
})
