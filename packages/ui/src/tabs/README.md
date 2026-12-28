# NTabs

`import NTabs from 'fuckmp-ui/tabs'`

`v-model:value` 绑定当前页签名。`options` 为 `{ name, tab }[]`。默认插槽放当前页内容。线型页签、选中主色和下划线对齐 Naive UI。

未支持的 Naive UI props：`type`（`bar` / `segment` / `card`）、`size`、`placement`、`animated`、`tabs-padding`、`theme`、`theme-overrides`。不提供 `NTabPane`，页签由 `options` 声明。

[最小用法](https://github.com/uxiew/fuckmp/blob/main/packages/ui/src/tabs/demo.md) · [可运行展示页](https://github.com/uxiew/fuckmp/blob/main/examples/ui-showcase/src/pages/tabs.vue)
