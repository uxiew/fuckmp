# NInput

`import NInput from 'fuckmp-ui/input'`

`v-model:value` 绑定字符串；`placeholder` 和 `disabled` 透传到原生 input。
`clearable` 默认关闭。开启后，输入框聚焦、非空且可编辑时才显示清除按钮，点按将绑定的值更新为空字符串、触发 `clear` 事件并请求重新聚焦输入框。

未支持的 Naive UI props：`type`（包括多行和密码模式）、`size`、`readonly`、`maxlength`、`minlength`、`autosize`、`show-count`、`show-password-on`、`status`、`round`、`loading`、`pair`、`separator`、`allow-input`、`default-value`、`input-props`、`theme`、`theme-overrides`。

[最小用法](https://github.com/uxiew/fuckmp/blob/main/packages/ui/src/input/demo.md) · [可运行展示页](https://github.com/uxiew/fuckmp/blob/main/examples/ui-showcase/src/pages/input.vue)
