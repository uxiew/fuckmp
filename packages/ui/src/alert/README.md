# NAlert

`import NAlert from 'fuckmp-ui/alert'`

默认占满父级宽度。支持 `title`、`type`（`default` / `info` / `success` / `warning` / `error`）、`closable`、`bordered`、`showIcon`。默认插槽为内容，`icon` 插槽可替换图标。关闭后隐藏并触发 `close`。配色对齐 Naive UI 浅色提示条。

未支持的 Naive UI props：`on-after-leave`、`theme`、`theme-overrides`。不提供 `header` 插槽。

[最小用法](https://github.com/uxiew/fuckmp/blob/main/packages/ui/src/alert/demo.md) · [可运行展示页](https://github.com/uxiew/fuckmp/blob/main/examples/ui-showcase/src/pages/alert.vue)
