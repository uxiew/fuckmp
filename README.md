# FuckMP

用熟悉的 Vue 3 单文件组件（`.vue`）写微信小程序，编译后直接得到微信开发者工具可导入的原生工程。

FuckMP 采用 **Native-first + Thin Runtime**：模板、样式、事件和组件优先编译成微信原生产物，必要的响应式更新通过 `setData` 桥接。不在小程序里运行 Vue 渲染器，也不承诺把任意 Vue 网页原样搬过来。

## 你可以用它做什么

- 用 `<script setup>`、TypeScript、CSS 或 SCSS 写页面和组件。
- 用 `ref`、`reactive`、`computed` 管理状态，用 `v-if`、`v-for` 和原生事件写交互。
- 用 props、emits、组件 `v-model` 和默认／具名插槽组合组件，也可以引用 npm 包公开的 Vue SFC。
- 构建或监听项目里的 `.vue` 文件变化，输出 WXML、WXSS、JS 和 JSON。

## 快速开始

准备 Node.js 18+、pnpm 8+（源码仓库使用 pnpm 10）和微信开发者工具。目前可从源码打包安装。在 `fuckmp` 仓库根目录运行：

```bash
pnpm install --frozen-lockfile
pnpm build
npm pack
cd ..
node fuckmp/dist/cli/index.js create my-miniprogram --typescript --scss
cd my-miniprogram
npm install --save-dev ../fuckmp/fuckmp-1.0.0.tgz
npm run build
```

把项目的 `dist/` 目录导入微信开发者工具。模板中的 `appId` 是占位值；有自己的小程序时，在 `vue3mp.config.js` 中换成实际 AppID，再重新构建。平时编辑页面可运行 `npm run dev`，它会监听 `.vue` 文件并更新产物。已有项目请看[真实项目迁移指南](docs/migration-guide.md)。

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

[`fuckmp-ui`](packages/ui/README.md) 是独立的 Vue SFC 源码包，提供 Button、Input、Space、Checkbox 和 CheckboxGroup。它借鉴 Naive UI 的基础 API，不是 Naive UI 的直接替代品。组件从各自的公开子路径导入，例如 `import NButton from 'fuckmp-ui/button'`。

想先看效果？在仓库根目录执行以下命令，再用微信开发者工具导入 `examples/ui-showcase/dist`：

```bash
pnpm install --frozen-lockfile
pnpm build
cd examples/ui-showcase
node ../../dist/cli/index.js build --app-id touristappid --clean
```

[展示项目源码](examples/ui-showcase/) · [展示构建与 UI 组件开发指南](packages/ui/docs/authoring.md)

## 支持到哪里

| 可以用 | 有哪些边界 |
| --- | --- |
| 原生模板指令、事件、静态插槽 | 不支持任意 JavaScript 模板表达式、作用域／动态插槽，也不模拟 `Transition` 或 `KeepAlive`。 |
| 响应式状态、可静态追踪的 watcher | 复杂动态来源不等价于 Vue watcher；不支持动态依赖注入。 |
| `defineProps`、`defineEmits`、`defineModel` | 不用 `defineExpose` 或 `useTemplateRef` 访问 Vue 组件实例。 |

不等价的能力可能被省略或替换，遇到编译警告请按[特性与限制](docs/features.md)调整写法。

## 配置、API 与文档

- **CLI**：`fuckmp` 也可写成 `fmp`；运行 `fuckmp --help` 查看命令。
- **配置**：用 `fuckmp build --config vue3mp.config.js` 指定配置文件，设置源码目录、输出目录、AppID 和页面／组件选项。详见[配置指南](docs/config-guide.md)。
- **Node.js API**：`import { FuckMPCompiler } from 'fuckmp'`，或使用 `createCompiler()` 创建实例，在脚本里调用 `compile()`、`compileFile()` 或 `watch()`。
- **常见构建失败排查**：先看 CLI 输出中的「诊断建议」，再按[特性与限制](docs/features.md#遇到编译降级)检查路径、SFC 写法和 AppID。

[文档索引](docs/README.md) · [特性与限制](docs/features.md) · [Vue 写法转换示例](docs/vue3_to_miniprogram_guide.md)

<details>
<summary>更多 CLI 命令示例</summary>

安装好 CLI 后可使用下列命令；`fuckmp dev [options]` 等价于 `build --watch`。

```bash
fuckmp create my-miniprogram --typescript --scss
fuckmp build --input src --output dist
fmp build --input src --output dist
fuckmp build --config vue3mp.config.js --minify
fuckmp build --config vue3mp.config.js --no-sourcemap
fuckmp dev --config vue3mp.config.js
fuckmp dev --input src --output dist --sourcemap --no-minify
fuckmp dev --config vue3mp.config.js --minify --no-sourcemap
```

</details>

<details>
<summary>编译回归测试索引</summary>

- TS + SCSS 基础模板：[脚手架编译测试](tests/cli/create-templates.test.ts)。
- 宏与模型：[类型 props](tests/e2e/define-props-type-based.test.ts)、[类型 emits](tests/e2e/typed-emits.test.ts)、[原生 v-model](tests/e2e/native-v-model.test.ts)、[默认值](tests/e2e/with-defaults-props.test.ts)、[props 解构](tests/e2e/reactive-props-destructure.test.ts)。
- 原生映射：[静态插槽与依赖注入](tests/e2e/slots-provide-inject-boundary.test.ts)、[组合式 API](tests/e2e/composition-api-native.test.ts)、[useId](tests/e2e/use-id-native.test.ts)。
- 降级边界：[模板](tests/e2e/unsupported-template-boundary.test.ts)、[watcher](tests/e2e/watcher-degrade.test.ts)、[defineExpose](tests/e2e/define-expose-degrade.test.ts)、[defineOptions](tests/e2e/define-options-degrade.test.ts)、[defineSlots](tests/e2e/define-slots-degrade.test.ts)、[useTemplateRef](tests/e2e/use-template-ref-degrade.test.ts)。
- 可选 DevTools 冒烟：`FUCKMP_REAL_DEVTOOLS_SMOKE=1 WECHAT_IDE_CLI=/path/to/cli pnpm test:real-devtools`（执行 `tsx scripts/real-miniprogram-devtools-smoke.ts`）。打包安装冒烟：`FUCKMP_PACKAGE_SMOKE=1 pnpm test:package-smoke`。两者默认跳过，详见[自动化测试与验收](docs/automation.md)。

</details>

## 许可证

MIT
