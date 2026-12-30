---
name: fuckmp
description: 使用 FuckMP 编译器将 Vue 3 Composition API 与 script setup 单文件组件构建为原生级性能的微信小程序 Page 与 Component 产物（WXML、WXSS、JS、JSON，零虚拟 DOM）。适用于新建或迁移基于 FuckMP 的小程序工程、编写高性能响应式页面与自定义组件、下沉 WXS 视图层逻辑、排查 WebView 与 Skyline 双引擎样式兼容以及执行编译验收。不适用于纯 Web 浏览器应用或基于 DOM 模拟的跨端运行时。
compatibility: Node.js >= 22.12.0, pnpm >= 10, WeChat Mini Program WebView and Skyline (glass-easel) runtimes.
metadata:
  author: uxiew
  version: 0.1.0-beta.1
---

# FuckMP Vue 3 小程序开发

用 Vue 3.5+ 的开发习惯编写原生级性能的微信小程序。`fuckmp` 在编译期将单文件组件（`.vue`）直接编译为原生 `Page` / `Component` 四件套（`.wxml`、`.wxss`、`.js`、`.json`），不注入虚拟 DOM 或浏览器 DOM 模拟层，仅保留极薄的 `@vue/reactivity` 到 `setData` 增量桥接。

## 何时使用

- 新建、脚手架初始化或重构基于 `fuckmp` 的微信小程序工程
- 编写 Vue 3 `<script setup lang="ts">` 页面、原生自定义组件（`fmp-mode="native"`）或零实例内联布局／排版组件（`fmp-mode="inline"`）
- 结合 `fuckmp-ui`（129 款 Naive UI 风格小程序组件与 5 个编译期静态组合式函数 `useMessage`、`useDialog`、`useNotification`、`useLoadingBar`、`useModal`）组装表单、导航、数据展示与浮层页面
- 优化小程序 `setData` 跨线程频次、编写 `<script lang="wxs">` 视图层纯函数或修复 Skyline（`glass-easel`）渲染差异
- 运行 `fuckmp build`、`wcc` / `wcsc` 与微信开发者工具 `wechatide` 自动化验收

## 任务路由表

| 任务场景 | 首选做法 | 深入参考资料 |
| --- | --- | --- |
| 编写页面、组件宏、`v-model`、`provide/inject`、`useTemplateRef` 或组合式函数 | 优先用 `<script setup lang="ts">` 编译期静态宏与原生组件模式 | [编译器能力与组件契约](references/compiler-and-macros.md) |
| 设计栅格/弹性容器、自定义组件宿主布局、WXS 纯函数或 Skyline 兼容样式 | 用 `fmp-mode="inline"` 或 `:fmp-host-style`，遵守双引擎 WXSS 红线 | [Skyline 双引擎与 WXS 红线](references/skyline-and-wxss.md) |
| 脚手架创建、构建配置、性能诊断与微信开发者工具真实验收 | 用 `fuckmp create/build/analyze` 配合 `wcc`/`wcsc` 与 `wechatide` 断言 | [CLI 配置与验收闭环](references/cli-and-verification.md) |

## 标准开发工作流

### 1. 保持 Pure ESM 工程骨架

1. `package.json` 保持 `"type": "module"`，配置文件使用 `vue3mp.config.js`（`export default defineConfig({ ... })`）。
2. 在 `src/app.vue` 声明全局样式与生命周期，在 `src/pages/<page>/index.vue` 编写页面，页面级窗口配置可放在同名 `index.json` 或 `defineOptions`。
3. 开启 TypeScript 时在 `src/env.d.ts` 中加入 `/// <reference types="fuckmp/wxs" />` 以获得 WXS 与小程序类型提示。

### 2. 选对组件编译模式以获取原生级性能

- **常规业务与有状态交互组件（默认 / `fmp-mode="native"`）**：编译为独立微信 `Component({...})`。拥有独立响应式作用域、生命周期、事件和 `relations` 级联 `provide/inject`。
- **高频无状态布局容器（`<template fmp-mode="inline">`）**：如 `NSpace`、`NFlex`、`NGrid`、`NGi`、`NLayout`、`NButtonGroup`、`NInputGroup`。编译期直接在父模板原地展开为 `<view>` / `<text>`，零自定义组件实例开销、零宿主包裹节点（彻底消除 Flex/Grid 子项被 `<n-*>` 宿主节点隔断的问题）。
- **原生自定义组件宿主样式穿透（`:fmp-host-style`）**：当 `fmp-mode="native"` 组件需要在父级 Flex 容器中占满宽度或按 prop 计算宿主尺寸时，在 `<template fmp-mode="native" :fmp-host-style="props.block ? 'display: block; width: 100%;' : ''">` 声明；编译器在调用点静态折叠或降级为合法 WXML 表达式。

### 3. 控制 `setData` 粒度与下沉 WXS

- `fuckmp` 运行时自动将挂载期状态合并为 **1 次**初始快照，同微任务拍内的多次 `ref` / `reactive` 更新按最小路径自动折叠，值未变时 **0 次** `setData`。
- 业务代码仍应避免把与视图无关的大列表或原始后端响应塞进 `ref`；纯展示型格式化、类名拼接和高频手势计算优先放进 `<script lang="wxs" module=" helpers">`（严格 ES5 语法）。
- 接入 `fuckmp-ui` 时始终使用按需深路径导入（例如 `import NButton from 'fuckmp-ui/button'`），使编译器只注册当前页面实际用到的 `usingComponents`。

### 4. 编译与双引擎验收

1. 运行 `pnpm build`（或 `npx fuckmp build --config vue3mp.config.js`），确认 **0 errors、0 warnings**。
2. 遇到不支持的 Web 专属特性（如 `<Transition>`、`<Teleport>`、动态 `<component :is>` 字符串或非 WXS 模板复杂函数调用），阅读编译器给出的精确行号与替代方案，不要用伪 DOM hack 绕过。
3. 交付 UI 改动前按 [CLI 配置与验收闭环](references/cli-and-verification.md) 执行 `wcc` / `wcsc` 静态校验与 `wechatide` 页面节点、数据、控制台零报错断言。

## 常见陷阱速查

- **不要假设 `<Transition>` 存在**：微信小程序 `wx:if` 销毁与 `setData` 单帧合并会吞掉入场过渡帧。入场动效直接写 CSS `@keyframes`（`animation-fill-mode: both`），离场动效使用显式 `closing` 状态 + `setTimeout` 延迟卸载，抽屉/弹窗使用原生 `<page-container>`。
- **不要在模板里直接调用普通 JS 辅助函数**：WXML 渲染线程无法同步调用逻辑层 JS 函数。把纯计算做成 `computed` 属性，或放入 `<script lang="wxs">` 模块。
- **不要在 WXSS 中踩 Skyline 雷区**：禁用 `currentColor`（Skyline 边框会退化为黑色）、`display: grid`、多层逗号 `box-shadow`、`inset: 0`、`pointer-events`，且 `text-overflow: ellipsis` 必须写在 `<text>` 上而非 `<view>` 上。完整对照见 [Skyline 双引擎与 WXS 红线](references/skyline-and-wxss.md)。
- **注意原生 `Number` 属性默认 `0` 哨兵**：微信 `Component` 的 `properties: { max: Number }` 未传值时默认为 `0` 而非 `undefined`；当 `0` 与“未限制”语义冲突时，默认设为 `-1` 或改用 `computed` 判别。
