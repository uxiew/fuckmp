# NSpin

`import NSpin from 'fuckmp-ui/spin'`

支持 `show`、`size`、`description`。默认插槽是被包裹内容。指示器使用 Naive UI 主色 `#18a058`。微信 WXSS 会丢掉组件内 `@keyframes`，因此指示器保持静态圆环，不播放旋转动画。

未支持的 Naive UI props：`delay`、`stroke`、`stroke-width`、`rotate`、`content-class`、`content-style`、`theme`、`theme-overrides`。不提供 `icon` / `description` 插槽。

[最小用法](https://github.com/uxiew/fuckmp/blob/main/packages/ui/src/spin/demo.md) · [可运行展示页](https://github.com/uxiew/fuckmp/blob/main/examples/ui-showcase/src/pages/spin.vue)
