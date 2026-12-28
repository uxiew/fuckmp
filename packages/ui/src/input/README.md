# NInput

`import NInput from 'fuckmp-ui/input'`

`v-model:value` 绑定字符串。默认占满父级宽度。支持 `placeholder`、`disabled`、`readonly`、`clearable`、`round`、`size`（`tiny` / `small` / `medium` / `large`）、`type`（`text` / `password` / `textarea`）、`status`、`maxlength`、`showCount`，以及 `prefix` / `suffix` 插槽。`clearable` 默认关闭；开启后，输入框聚焦、非空且可编辑时才显示清除按钮。默认浅色对齐 Naive UI：中号高度 34px、圆角 3px、聚焦边框 `#18a058`。

未支持的 Naive UI props：`minlength`、`autosize`、`show-password-on`、`loading`、`pair`、`separator`、`allow-input`、`default-value`、`input-props`、`passively-activated`、`count-graphemes`、`theme`、`theme-overrides`。不提供 `NInputGroup`。

[最小用法](https://github.com/uxiew/fuckmp/blob/main/packages/ui/src/input/demo.md) · [可运行展示页](https://github.com/uxiew/fuckmp/blob/main/examples/ui-showcase/src/pages/input.vue)
