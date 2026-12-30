/**
 * create 命令基础模板文件内容生成。
 */

import { FUCKMP_TEMPLATE_VERSION_RANGE } from '@/version.js'

/**
 * create 命令模板特性开关。
 */
export interface CreateTemplateFeatures {
  typescript: boolean
  scss: boolean
}

/**
 * 创建基础模板文件集合。
 */
export function createBasicTemplateFiles(features: CreateTemplateFeatures): Record<string, string> {
  const ext = features.typescript ? 'ts' : 'js'
  const styleExt = features.scss ? 'scss' : 'css'
  const files: Record<string, string> = {
    'package.json': createPackageJson(features),
    'src/app.vue': createAppVue(ext, styleExt),
    'src/pages/index/index.vue': createIndexPage(ext, styleExt),
    'src/components/HelloWorld.vue': createHelloWorldComponent(ext, styleExt),
    'vue3mp.config.js': createConfig(features),
    '.gitignore': createGitignore(),
    'README.md': createReadme(),
    'AGENTS.md': createAgentsMd(features)
  }

  if (features.typescript) {
    files['tsconfig.json'] = createTSConfig()
    files['src/env.d.ts'] = '/// <reference types="fuckmp/wxs" />\n'
  }

  return files
}

/**
 * 创建 package.json
 */
function createPackageJson(features: CreateTemplateFeatures): string {
  const dependencies = {
    vue: '^3.5.35'
  }

  const devDependencies = {
    fuckmp: FUCKMP_TEMPLATE_VERSION_RANGE,
    ...(features.typescript ? { typescript: '^5.6.2' } : {}),
    ...(features.scss ? { sass: '^1.69.0' } : {})
  }

  return JSON.stringify({
    name: '{{PROJECT_NAME}}',
    version: '0.1.0',
    type: 'module',
    description: 'Vue3 微信小程序项目',
    scripts: {
      dev: 'fuckmp build --config vue3mp.config.js --watch',
      build: 'fuckmp build --config vue3mp.config.js',
      'build:prod': 'fuckmp build --config vue3mp.config.js --minify --no-sourcemap'
    },
    dependencies,
    devDependencies
  }, null, 2)
}

/**
 * 创建 App.vue
 */
function createAppVue(ext: string, styleExt: string): string {
  return `<template>
  <view class="app">
    <!-- 应用根组件 -->
  </view>
</template>

<script setup lang="${ext}">
// 应用初始化逻辑
</script>

<style lang="${styleExt}">
.app {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
}
</style>`
}

/**
 * 创建首页
 */
function createIndexPage(ext: string, styleExt: string): string {
  return `<template>
  <view class="index-page">
    <HelloWorld :msg="message" @click="handleClick" />
  </view>
</template>

<script setup lang="${ext}">
import { ref } from 'vue'
import HelloWorld from '@/components/HelloWorld.vue'

const message = ref('欢迎使用 Vue3 小程序!')

const handleClick = () => {
  console.log('Hello World clicked!')
}
</script>

<style lang="${styleExt}" scoped>
.index-page {
  padding: 20rpx;
}
</style>`
}

/**
 * 创建 HelloWorld 组件（区分 TS 类型声明与纯 JS 运行时宏声明）
 */
function createHelloWorldComponent(ext: string, styleExt: string): string {
  const macroBlock = ext === 'ts'
    ? `defineProps<{
  msg: string
}>()

defineEmits<{
  click: []
}>()`
    : `defineProps({
  msg: {
    type: String,
    required: true
  }
})

defineEmits(['click'])`

  return `<template>
  <view class="hello-world" @tap="$emit('click')">
    <text class="message">{{ msg }}</text>
  </view>
</template>

<script setup lang="${ext}">
${macroBlock}
</script>

<style lang="${styleExt}" scoped>
.hello-world {
  text-align: center;
  padding: 40rpx;
  background: #f5f5f5;
  border-radius: 20rpx;
}

.message {
  font-size: 32rpx;
  color: #333;
}
</style>`
}

/**
 * 创建纯 ESM 配置文件
 */
function createConfig(features: CreateTemplateFeatures): string {
  return `export default {
  input: 'src',
  output: 'dist',
  appId: 'your-app-id',
  features: {
    scriptSetup: true,
    typescript: ${features.typescript},
    scss: ${features.scss},
    compositionApi: true
  },
  optimization: {
    minify: false,
    sourcemap: true
  }
}
`
}

/**
 * 创建 .gitignore
 */
function createGitignore(): string {
  return `node_modules/
dist/
.DS_Store
*.log
.env.local
.env.*.local`
}

/**
 * 创建 README.md
 */
function createReadme(): string {
  return `# {{PROJECT_NAME}}

Vue3 微信小程序项目

## 开发

\`\`\`bash
# 安装依赖
pnpm install

# 开发模式
pnpm dev

# 构建
pnpm build

# 生产构建
pnpm build:prod
\`\`\`

## 目录结构

\`\`\`
src/
├── app.vue          # 应用入口
├── pages/           # 页面
├── components/      # 组件
└── utils/           # 工具函数
\`\`\`
`
}

/**
 * 创建 TypeScript 配置
 */
function createTSConfig(): string {
  return JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      allowArbitraryExtensions: true,
      strict: true,
      jsx: 'preserve',
      esModuleInterop: true,
      skipLibCheck: true,
      forceConsistentCasingInFileNames: true,
      baseUrl: '.',
      paths: {
        '@/*': ['src/*']
      }
    },
    include: ['src/**/*'],
    exclude: ['node_modules', 'dist']
  }, null, 2)
}

/**
 * 创建 AGENTS.md（AI 编码代理协作规范）
 */
function createAgentsMd(features: CreateTemplateFeatures): string {
  return `# {{PROJECT_NAME}} AI 协作指南

本项目基于 \`fuckmp\` 将 Vue 3 单文件组件（\`<script setup${features.typescript ? ' lang="ts"' : ''}>\`）编译为微信小程序原生 \`Page\` / \`Component\` 产物（WXML / WXSS / JS / JSON），无虚拟 DOM 运行时。

## 核心规则

- **纯 ESM 与脚本约定**：保持 \`"type": "module"\`，使用 \`vue3mp.config.js\`（\`export default\`），优先使用 \`defineProps\`、\`defineEmits\`、\`defineModel\`、\`computed\` 与 \`watch\`。
- **原生级性能红线**：小范围更新响应式状态以利用同拍 \`setData\` 路径合并；视图层高频几何或格式化逻辑可放入 \`<script lang="wxs" module="...">\`（纯 ES5，不用正则字面量）。
- **UI 组件库接入**：安装 \`fuckmp-ui\` 后统一走深路径按需导入（如 \`import NButton from 'fuckmp-ui/button'\`），不从聚合根全量引入。
- **WebView + Skyline 双引擎样式安全**：避免在 WXSS 中使用 \`currentColor\`、多层逗号分隔 \`box-shadow\`、\`inset: 0\`、\`pointer-events\` 或在非 \`<text>\` 节点上依赖 \`text-overflow: ellipsis\`。
- **Agent Skills 同步**：安装 \`fuckmp\` 或 \`fuckmp-ui\` 后，可通过 \`npx skills add uxiew/fuckmp\` / \`npx skills add uxiew/fuckmp-ui\`（或读取 \`node_modules/fuckmp/skills/fuckmp/SKILL.md\`）加载完整编译与组件规范。

## 常用验证命令

\`\`\`bash
pnpm build
pnpm build:prod
\`\`\`
`
}
