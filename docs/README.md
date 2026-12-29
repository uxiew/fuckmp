# FuckMP 文档

FuckMP 是面向微信小程序的 Vue 3 SFC 编译器。它把页面和组件转换成原生的 JS、JSON、WXML、WXSS，只保留需要的运行时桥接。适合想沿用 Vue 写法、又希望产物遵循微信原生组件与事件机制的项目；不是 Web Vue 的兼容层。

## 使用指南

| 文档 | 什么时候看 |
| --- | --- |
| [项目 README](../README.md) | 从源码安装，创建项目并编译第一个页面。 |
| [特性与限制](features.md) | 查支持哪些写法、产物是什么，以及哪些语义会降级。 |
| [手写 WXS 指南](wxs-guide.md) | 声明视图层模块，绑定原生事件并排查 WXS 诊断。 |
| [Vue 写法转换示例](vue3_to_miniprogram_guide.md) | 对照 Vue 写法和原生输出，查 SCSS 导入、项目目录及草稿文件约定。 |
| [配置指南](config-guide.md) | 设置编译参数、应用、页面、组件与微信项目配置。 |
| [项目迁移指南](migration-guide.md) | 逐页迁移已有项目，排查问题并核对验收项。 |
| [平台基线与 Vue 能力矩阵](latest-platform-baseline.md) | 查 Vue 版本、宏支持和对应的编译回归覆盖。 |
| `fuckmp-ui` 独立组件包（`github:uxiew/fuckmp-ui`，同级 `../fuckmp-ui/README.md`） | 查独立组件包可用组件、展示页与公开导入路径。 |

CLI 未显式配置 `mode` 时，单次 `build` 默认是 `production`，`dev` 和 `build --watch` 默认是 `development`。

## 开发、验收与历史设计

| 文档 | 内容 |
| --- | --- |
| [自动化测试与验收](automation.md) | 单测、原生产物验收、DevTools 和 npm 打包的可选检查。 |
| [微信开发者工具验收](acceptance/devtools-acceptance.md) | 原样产物的模拟器复跑、UI / Vue 3 DX 验收及报告格式。 |
| [微信原生行为与最小复现](acceptance/wechat-native-gotchas.md) | 模拟器和原生编译器中的边界、对照及复现。 |
| `fuckmp-ui` 组件开发指南（同级 `../fuckmp-ui/docs/authoring.md`） | 维护独立的 `fuckmp-ui` 仓库并构建展示页。 |
| [编译器内置 UI 契约](ui-component-contract.md) | 维护编译器内的虚拟入口 `fuckmp/ui`；不是独立 UI 包文档。 |
| [模板编译契约](native-template-contract.md) | Vue 模板到 WXML 的映射、诊断及编译阶段接口。 |
| [Native-first 运行时边界](native-first-runtime-boundary.md) | 解释哪些能力留在产物中，哪些必须在编译期处理。 |
| [computed / watch 变更判定](native-computed-watch-semantics.md) | 说明引用身份、视图更新和回调何时触发。 |
| [Phase 1 产物验收记录](phase-1-p-acceptance.md) | 示例项目编译验收过程及修复记录。 |
| [软件工程整改与演进计划](remediation-plan.md) | R1–R5 五阶段工程标准化、微信 3.x 样式合规与开发期架构收敛路线。 |
| [TODO 与开发记录](TODO.md) | 内部交付记录和后续计划，不替代用户特性说明。 |
| [插件架构设计](plugin-architecture.md) | 历史架构提案，不作为当前公开 API 指南。 |
| [运行时增强方案](runtime_enhancement_plan.md) | 历史运行时调研与推进计划。 |
| [运行时代理技术记录](runtime_proxy_system_achievement.md) | 历史代理方案与阶段性记录。 |
| [早期设计与原型](plan/design.md) | 早期编译器设计；同目录 TypeScript 文件为原型。 |
