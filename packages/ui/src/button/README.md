# NButton

`import NButton from 'fuckmp-ui/button'`

`type`（`default` / `tertiary` / `primary` / `info` / `success` / `warning` / `error`）、`size`（`tiny` / `small` / `medium` / `large`）、`round`、`circle`、`dashed`、`ghost`、`text`、`block`、`disabled`、`loading`。事件 `click` 发送原生 tap 事件。支持默认和 `icon` 插槽。默认浅色对齐 Naive UI：中号高度 34px、圆角 3px、主色 `#18a058`。默认按钮背景透明，只保留 1px 边框。

未支持的 Naive UI props：`secondary`、`quaternary`、`strong`、`color`、`text-color`、`tag`、`attr-type`、`focusable`、`keyboard`、`bordered`、`icon-placement`、`render-icon`、`spin-props`、`native-focus-behavior`、`theme`、`theme-overrides`。不提供 `NButtonGroup`。

[最小用法](https://github.com/uxiew/fuckmp/blob/main/packages/ui/src/button/demo.md) · [可运行展示页](https://github.com/uxiew/fuckmp/blob/main/examples/ui-showcase/src/pages/button.vue)
