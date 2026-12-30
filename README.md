# FuckMP

用熟悉的 Vue 3 单文件组件（`.vue`）写微信小程序，编译后直接得到微信开发者工具可导入的原生工程。

FuckMP 采用 **Native-first + Thin Runtime**：模板、样式、事件和组件优先编译成微信原生产物，必要的响应式更新通过 `setData` 桥接。不在小程序里运行 Vue 渲染器，也不承诺把任意 Vue 网页原样搬过来。

## 你可以用它做什么

- 用 `<script setup>`、TypeScript、CSS 或 SCSS 写页面和组件。
- 用 `ref`、`reactive`、`computed` 管理状态，用 `v-if`、`v-for` 和原生事件写交互。
- 用 props、emits、组件 `v-model` 和默认／具名插槽组合组件，也可以引用 npm 包公开的 Vue SFC。
- 构建或监听项目里的 `.vue` 文件变化，输出 WXML、WXSS、JS 和 JSON。

## 快速开始

准备 Node.js 22.12+、pnpm 10+ 和微信开发者工具。目前可从源码打包安装。在 `fuckmp` 仓库根目录运行：

```bash
pnpm install --frozen-lockfile
pnpm build
npm pack
cd ..
node fuckmp/dist/cli/index.js create my-miniprogram --typescript --scss
cd my-miniprogram
npm install --save-dev ../fuckmp/fuckmp-0.1.0-beta.1.tgz
npm run build
```

把项目的 `dist/` 目录导入微信开发者工具。模板中的 `appId` 是占位值；有自己的小程序时，在 `fuckmp.config.ts` 或 `vue3mp.config.js` 中换成实际 AppID，再重新构建。平时编辑页面可运行 `npm run dev`，它会监听 `.vue` 文件并更新产物。已有项目请看[真实项目迁移指南](docs/migration-guide.md)。

### 写个计数器

把 `src/pages/index/index.vue` 换成下面的内容，保存后查看首页：

```vue
<script setup lang="ts">
import { ref } from 'vue'

const count = ref(0)
function increment() {
  count.value++
}
</script>

<template>
  <button @tap="increment">点了 {{ count }} 次</button>
</template>
```

编译会在 `dist/pages/index/` 下生成 `index.wxml`、`index.wxss`、`index.js` 和 `index.json`。按钮使用微信的 `tap` 事件；页面的计数更新走 `setData`。

## UI 组件与展示页

`fuckmp-ui`（独立仓库 `github:uxiew/fuckmp-ui`，当前同处 `0.1.0-beta.x` 预发布阶段）是独立维护的 Vue 3 SFC 源码包，提供 **129 款**对标 Naive UI 视觉与过渡动效的小程序组件（覆盖上游 Naive UI 全部 92 个可移植组件目录及多导出子组件，含 24 个 `fmp-mode="inline"` 零实例布局／排版容器、5 个编译期静态组合式函数 `useMessage`、`useDialog`、`useNotification`、`useLoadingBar`、`useModal` 以及面向 AI 的 `llms.txt` / `llms-full.txt` 索引），支持微信 WebView 与 Skyline（`glass-easel`）双渲染引擎。组件与组合式函数从各自的公开子路径按需导入，例如 `import NButton from 'fuckmp-ui/button'`、`import { useModal } from 'fuckmp-ui/modal/composable'`。

本地协同开发时，将 `fuckmp` 与 `fuckmp-ui` 并排放在同级目录（`../fuckmp-ui`）：在本仓库执行 `pnpm test:linked-ui` 即可自动构建最新编译器并联动运行 `fuckmp-ui` 的全套快照、运行时、文档、`llms.txt` 与 131 路由展示小程序构建门禁，随后用微信开发者工具导入 `../fuckmp-ui/examples/ui-showcase/dist`。双仓均随包内置符合 `agentskills.io` 规范的 AI 编码代理技能（`npx skills add uxiew/fuckmp`、`npx skills add uxiew/fuckmp-ui`）。

## 支持到哪里

| 可以用 | 有哪些边界 |
| --- | --- |
| 原生模板指令、事件、静态插槽；可静态解析的作用域插槽参数在编译期替换 | 不支持任意 JavaScript 模板表达式或动态插槽名；无法静态解析的作用域插槽会降级，不模拟 `Transition` 或 `KeepAlive`。 |
| 响应式状态、可静态追踪的 watcher | 复杂动态来源不等价于 Vue watcher；不支持动态依赖注入。 |
| `defineProps`、`defineEmits`、`defineModel`、`useTemplateRef` | `useTemplateRef` 与静态模板 `ref` 原生映射到微信组件实例或 `SelectorQuery` 句柄（组件级 `defineExpose` 支持暴露同步／异步方法）；不提供浏览器 Vue 公开实例或页面级 `defineExpose`。 |

不等价的能力可能被省略或替换，遇到编译警告请按[特性与限制](docs/features.md)调整写法。

## 配置、API 与文档

- **CLI**：`fuckmp` 也可写成 `fmp`；运行 `fuckmp --help` 查看命令。
- **配置**：原生支持 TypeScript（`fuckmp.config.ts` / `vue3mp.config.ts`）、ESM JavaScript 与 JSON 配置，可从根入口导入 `defineConfig`；用 `fuckmp build --config vue3mp.config.js`（或 `--config fuckmp.config.ts`）指定配置文件，设置源码目录、输出目录、AppID 和页面／组件选项。详见[配置指南](docs/config-guide.md)。
- **Node.js API**：`import { FuckMPCompiler } from 'fuckmp'`，也可配合 `createCompiler()` 或 `defineConfig()` 在脚本里调用 `compile()`、`compileFile()` 或 `watch()`。
- **常见构建失败排查**：先看 CLI 输出中的「诊断建议」，再按[特性与限制](docs/features.md#遇到编译降级)检查路径、SFC 写法和 AppID。

[文档索引](docs/README.md) · [特性与限制](docs/features.md) · [Vue 写法转换示例](docs/vue3_to_miniprogram_guide.md)

<details>
<summary>更多 CLI 命令示例</summary>

安装好 CLI 后可使用下列命令；`fuckmp dev [options]` 等价于 `build --watch`。
未显式配置 `mode` 时，单次 `build` 默认用 `production`，
`dev` / `build --watch` 默认用 `development`。例如，对象式 `defineEmits` 的 payload 校验仅在开发模式生成；
`--minify` 和 `--no-minify` 只控制压缩，不改变模式。

```bash
fuckmp create my-miniprogram --typescript --scss
fuckmp build --input src --output dist
fmp build --input src --output dist
fuckmp build --config vue3mp.config.js --minify
fuckmp build --config vue3mp.config.js --no-sourcemap
fuckmp dev --config vue3mp.config.js
fuckmp dev --input src --output dist --sourcemap --no-minify
fuckmp dev --config vue3mp.config.js --minify --no-sourcemap
fuckmp wxs-types src/utils/fmt.wxs
```

</details>

[自动化测试与验收](docs/automation.md)

## 许可证

MIT
