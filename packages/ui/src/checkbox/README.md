# NCheckbox

`import NCheckbox from 'fuckmp-ui/checkbox'`

独立使用时，`v-model:checked` 绑定布尔值；在 `NCheckboxGroup` 中，`value` 为唯一的字符串、数字或布尔值，组模型优先。支持 `disabled`、`indeterminate`、`size`（`small` / `medium` / `large`），未传 `label` 时渲染默认插槽。默认浅色对齐 Naive UI：16px 方框、选中主色 `#18a058`。

未支持的 Naive UI props：`default-checked`、`checked-value`、`unchecked-value`、`focusable`、`theme`、`theme-overrides`。

[最小用法](https://github.com/uxiew/fuckmp/blob/main/packages/ui/src/checkbox/demo.md) · [可运行展示页](https://github.com/uxiew/fuckmp/blob/main/examples/ui-showcase/src/pages/checkbox.vue)
