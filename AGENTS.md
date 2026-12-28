# AI 协作指南

## 项目目标

让开发者像写 Vue 3 项目一样写微信小程序：优先支持地道的 Composition API 与 `<script setup>`，由编译器抹平可映射的体验差异。产物是原生 WXML、WXSS、JS、JSON，从 `Page` / `Component` 运行；不引入 Vue 渲染器、VDOM 或 DOM 模拟。只保留响应式与 `setData` 所需的薄桥。不能原生等价实现时，给出源码文件、行号、降级行为和可用替代，不做无声失效。

## 改哪里

| 任务 | 主要入口 |
| --- | --- |
| 模板、表达式、事件、模型 | `src/parser/template-parser.ts`、`src/transformer/vue-template-*`、`src/transformer/wxml-*`；静态映射优先。 |
| setup、宏、作用域、脚本生成 | `src/parser/script-*`、`src/transformer/script-*`、`src/transformer/macro-handlers/`。 |
| 项目级配置、产物与薄运行时 | `src/config/project-config.ts`、`src/compiler/`、`src/compiler/codegen/`、`src/generator/`；薄运行时仅保留 `core` 与 `reactivity` 注入生成。 |
| UI | 独立 `fuckmp-ui` 在 `packages/ui/`、展示页在 `examples/ui-showcase/`；编译器内置虚拟入口 `fuckmp/ui` 已冻结（不再新增组件），不混改。 |

共享 `TransformContext`（`src/types/compiler.ts`）只做增量扩展：新增字段应可选，不重命名、移除或改变既有字段契约；让不相关的调用方无需跟改。

## 交付

- PR 描述、评审回复和验收报告使用中文。将同一批改动集中提交、减少推送，节约 GitHub Actions 配额；未授权不推送。
- 先写最小 Vue SFC 复现和回归；优先检查最终产物。运行 `pnpm test:run`，涉及生成或 UI 时再按[自动化索引](docs/automation.md)跑对应产物检查。
- 不凭 `wcc` 或 `wcsc` 退出码判断通过。区分静态编译、DevTools 模拟器和真机；只拿原样产物验收，手改只能作单独的对照。
- [DevTools 验收流程](docs/acceptance/devtools-acceptance.md) · [微信原生行为与复现](docs/acceptance/wechat-native-gotchas.md) · [文档索引](docs/README.md)。
