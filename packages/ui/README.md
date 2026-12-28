# fuckmp-ui

Vue 3 SFC 组件源码包，由支持原生小程序目标的 fuckmp 编译；不需要 Vue 渲染器，也不引用编译器的内部模块。

按需引用 `fuckmp-ui/<组件名>`。当前组件：`button`、`input`、`space`、`divider`、`checkbox`、`checkbox-group`、`radio`、`radio-group`、`switch`、`tag`、`card`、`alert`、`badge`、`avatar`、`empty`、`progress`、`spin`、`tabs`。展现对齐 Naive UI 默认浅色主题，API 是子集，不是 Naive UI 的直接替代品。

需要兼容的 `fuckmp` 编译器（版本见 `peerDependencies`）。使用 `import type { ButtonProps } from 'fuckmp-ui/button/types'` 导入公开类型。

每个组件目录的 README、最小用法和 [UI 开发指南](docs/authoring.md) 随 npm 包发布。[可运行展示源码](https://github.com/uxiew/fuckmp/tree/main/examples/ui-showcase)在项目仓库。

在源码仓中运行 `pnpm type-check`、`pnpm test` 和 `pnpm check:generated`。测试只依赖 `fuckmp` 的公开入口；拆成独立仓时，将开发依赖中的 `workspace:^` 改为对应的发布版本。
