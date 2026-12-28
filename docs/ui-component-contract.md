# 原生 UI 组件编译约定

本文只说明编译器内置的虚拟入口 `fuckmp/ui`（**已进入维护冻结状态**：仅保留既有 23 个基础组件契约以维持向后兼容，禁止继续新增内置虚拟组件）。所有新组件与新视觉/交互能力统一在独立的 `fuckmp-ui` SFC 包（`packages/ui/`，导入路径 `fuckmp-ui` 或 `fuckmp-ui/<组件名>`）中演进，其组件 API 与维护方式见[包说明](../packages/ui/README.md)和[开发指南](../packages/ui/docs/authoring.md)。

```vue
<script setup>
import { GridRow, GridCol, Icon as MediaIcon } from 'fuckmp/ui'
</script>

<template>
  <GridRow :gutter="16" align="center">
    <GridCol :span="6"><MediaIcon name="search" :size="18" /></GridCol>
    <GridCol :span="18"><text>媒体</text></GridCol>
  </GridRow>
</template>
```

`fuckmp/ui` 是编译器识别的虚拟入口，不是小程序运行时模块。只支持值的具名导入（可以用 `as` 改名）；模板里用导入名或对应的 kebab-case。与微信原生标签相同的拼写始终保留为原生标签（例如 `<button>`、`<checkbox-group>`）；此时请使用 `<Button>`、`<CheckboxGroup>` 或不冲突的别名。没有该导入时不会启用库组件，同名项目组件走普通 SFC 解析。不要在脚本逻辑中把这些导入当作函数或对象调用。只在 Vue 模板 AST 路径展开；若退回字符串转换，编译器会提示。

## 新增一个组件

1. 在 `src/transformer/ui/components/<name>.ts` 建一个文件，导出 `satisfies InlineUiComponent` 或 `satisfies NativeUiComponent` 的对象。定义见 `src/transformer/ui/contract.ts`；可复用的编译常量集中在 `src/transformer/ui/theme.ts`。
2. 在 `src/transformer/ui/registry.ts` 加一个具名导出映射。无需改标签全局映射，也不要把纯布局加入原生组件清单。
3. 在 `tests/e2e/ui-components.test.ts` 增加端到端断言；独立组件也可用单独的 `tests/e2e/ui-<name>.test.ts`。至少检查静态、动态、不支持的写法及定位，和未使用时不产生 WXSS。复杂事件或状态用 `tests/helpers/native-wechat.ts` 验证。

### 内联（默认）

- `root` 是一个无条件原生根。用 `children` 描述结构，用 `{ slot: 'default' }` 接收默认内容；用 `{ slot: 'heading' }` 接收 `<template #heading>` 等已声明的静态内容。内联投影不创建真正的 `slot`；不支持插槽作用域、动态命名或投影入口上的条件/循环。把 `v-if/v-for` 写到插槽内容里。
- `props` 描述类型、默认值、静态枚举/范围。平台支持静态属性和简单的 `:prop` 字面量、变量、点号或简单下标读取（包括循环别名）。`length` 接受非负数或带单位的 CSS 长度（也接受 `auto`）；`spacing` 接受非负数、预设名或用 `:prop="[水平, 垂直]"` 传入的非负数字对。函数调用、复杂表达式、动态键和对象展开不参与映射，给出文件/行号告警，使用声明默认值或省略。动态值的类型、枚举及范围由调用方保证。
- 节点 `map` 用 `to: 'attr'` 改名/传值（保留布尔类型）、`to: 'class'` 按声明的有限值表选类、`to: 'style'` 设置单个样式值或计算数值样式。数值可指定 `multiply/divide/unit`；间距可指定 `axis: 0` 取水平、`axis: 1` 取垂直，并可用 `fallbackProp` 指定未提供时读取的属性。`text` 把指定 prop 作为纯文本写入节点，不解析标记。`when` 按 prop 真值控制节点，`whenSlot` 按静态插槽是否提供控制节点；静态分支在编译时裁掉。自带根 `class/style` 与用户绑定合并；不得为同一属性重复写静态值与映射值。
- `events` 把公共事件名映射到根节点的原生事件名，如 `{ click: 'tap' }`。在内联子节点声明 `events` 可把静态事件名绑定到对应子节点而非根；动态分支只由当前渲染的原生节点接收事件。外层条件、循环、修饰符、事件处理和原生 `v-model` 走已有 WXML/JS 生成链；纯布局和展示的内联展开不增加 JS/WXS，内联组件不生成注册项。原生表单按需生成模型写回及模板辅助代码。
- 本组件的 `wxss` 写原生 WXSS，使用 `fmp-ui-*` 命名，只输出到实际使用本组件的页面/组件中，每个 SFC 去重。用户样式跟在库样式之后。公共主题常量在编译时展开；库不要依赖 Vue 主题对象或全局注入。
- 父级 `selection` 声明 `channel`、模型属性 `modelProp` 以及等值或数组成员比较（`equals` / `includes`）；同一 `channel` 的 `selectionItem` 声明取值属性 `valueProp` 与被驱动属性 `stateProp`。该规则只应用于编译可见的内联内容。
- 动态分支共享的纯原生插槽内容可复用为一个 WXML 模板。含自定义组件或不能静态解析绑定的插槽保留原展开方式，避免改变原生插槽和注入的作用域。
- 内联根节点的 `modelWrite` 为普通 `v-model` 指定原生事件 `event`、可选的单向绑定属性 `attribute` 和写回源 `source`：`{ prop }` 取调用方属性，`{ constant }` 写入常量，`{ indexInto }` 用 `event.detail.value` 索引指定的数组属性（无效索引不写入）。未设置时继续使用原生表单写回。

### 原生组件（只用于必要的状态/生命周期）

- 声明 `kind: 'native'`、唯一的 `fmp-ui-*` 原生标签和相对小程序输入根目录的 `.vue` 源路径。源码必须由普通 Vue SFC 编译流程发现并生成微信 `Component`；本阶段不复制 npm 外部源码或资源。
- 不提供映射时，常规属性、事件、原生插槽和 `v-model` 沿用项目组件规则。若需要转换，在 `props`、`root.map`、`events` 中声明，并在 `slots` 中列出接收的静态插槽（省略时映射模式只接收 default）；父 SFC 输出原生命名插槽包装，子 SFC 声明真实插槽。
- 只在模板使用时给父页面/组件写入 `usingComponents`；不要为内联实现或未引用的库标签注册 JSON。组件的内部样式仍放在自己的 SFC 并服从微信样式隔离；描述对象的 WXSS 仅用于调用方对组件根部的装饰。

## 首批实现

| 组件 | 属性与产物 |
|---|---|
| GridRow | `gutter`（rpx），`align`（start/center/end/stretch/baseline），`justify`（start/center/end/space-between/space-around/space-evenly），`wrap`（默认 true）。原生 flex `view`；行通过局部 WXSS 自定义属性把半 gutter 传给列。 |
| GridCol | `span`（1–24，默认 24），`offset`（0–23）。原生 `view`；宽度/偏移按 24 列生成百分比，默认插槽。 |
| Icon | `name`（微信内置图标类型，默认 info）、`size`（px，默认 24）、`color`（原生 icon）、`src`（给定时渲染 `image`）、`label`（根上的 aria-label）、`click` 转 tap；无插槽。 |
| Space | `direction`（horizontal/vertical，默认 horizontal）、`size`（默认 medium）、`gap`（显式提供时优先于 `size`）、`align`、`justify`、`wrap`（默认 true）。 |
| Flex | `vertical`（默认 false）、`gap`（默认 medium）、`align`、`justify`、`wrap`（默认 true）。 |
| Layout / LayoutHeader / LayoutContent / LayoutFooter / LayoutSider | `height`（数值按 rpx，也接受如 `50vh`、`100%` 的长度），`scroll`（默认 false，为真时使用纵向原生 `scroll-view`；滚动区必须有确定高度）。主容器内按纵向排列；横向并列时可用 `Flex` 包裹 `LayoutSider` 与内容区，通过 `style` 为侧栏指定宽度。 |

`Space` 和 `Flex` 用子元素外边距实现间距，不依赖 flex `gap`。数值按 rpx；可传 `small`（8、4）、`medium`（12、8）、`large`（16、12）或 `:gap="[18, 12]"`（水平、垂直）。`align` 和 `justify` 采用表中 GridRow 相同的值，也接受 `flex-start` 和 `flex-end`。

## 表单组件

| 组件 | 原生标签与映射 |
|---|---|
| Button | `button`；保留默认内容，`type`、`size`、`disabled`、`loading` 透传，`openType` / `formType` 转为 `open-type` / `form-type`。`block` 为真时占满行宽；`tap` 和 `click` 都监听原生 tap。 |
| Input | `input`；`modelValue` → `value`，`type`、`placeholder`、`maxlength`、`disabled`、`password` 为原生属性。 |
| Textarea | `textarea`；`modelValue` → `value`，`placeholder`、`maxlength`、`disabled` 为原生属性。原生多行输入只支持文本，不支持密码遮盖或其他键盘类型；需要密码遮盖时使用 `Input`。 |
| Switch | `switch`；`modelValue` → `checked`，`disabled`、`color` 透传。 |
| Checkbox / Radio | `checkbox` / `radio`；`value`、`checked`、`disabled`、`color` 透传。 |
| CheckboxGroup / RadioGroup | `checkbox-group` / `radio-group`；保留默认内容，模型分别为字符串数组和单个字符串。通过 `v-model` 或 `modelValue` 绑定时，组内编译可见的 Checkbox / Radio 根据模型自动设置 `checked`，包括初始渲染和程序化更新；无需单独绑定。复选组按需生成 WXS 成员检查，单选组直接使用 WXML 比较。独立子项仍可自行绑定 `checked`。 |

Input 和 Textarea 透传 `input`、`confirm`、`focus`、`blur` 原生事件，`update:modelValue` 收到 input 的 `event.detail.value`。Switch 和两个组组件从原生 change 的 `event.detail.value` 读取模型值（分别为布尔值、字符串数组、字符串）。`v-model`（包括循环项）复用同标签的原生写回逻辑；模型写回和显式监听可共用原生事件绑定。

用 `pnpm exec vitest run tests/e2e/ui-components.test.ts` 验证产物。WXSS 自定义属性、图标、布局和真机样式仍以目标微信基础库及真机效果为准。

## 展示组件

| 组件 | 属性与产物 |
|---|---|
| Text | `type`（default/primary/info/success/warning/error）、`strong`、`size`（正数，px）、`color`（覆盖语义色）、`selectable`（原生 `user-select`）、`ellipsis`（单行省略，需有可用宽度）。默认插槽，输出原生 `text`；如需在同一 SFC 区分原生 `<text>` 与库组件，可把库组件导入为 `Text as UiText`。 |
| Divider | `vertical`、`dashed`、`titlePlacement`（left/center/right，默认 center）。横向时用默认插槽投递标题；竖向时不渲染标题。 |
| Tag | `type`（同 Text）、`size`（small/medium/large，默认 medium）、`round`、`bordered`（默认 true）、`closable`。默认插槽为标签内容；关闭控件的原生 tap 绑定 `@close`，标签是否移除由调用方控制。需要阻止 tap 冒泡时可写 `@close.stop`。 |
| Card | `title`、`bordered`（默认 true）、`size`（small/medium/large/huge，默认 medium）。支持默认、`header`、`footer` 静态插槽；`header` 优先于 `title`。 |
| Cell | `title`、`description`、`bordered`（默认 true）、`url`、`openType`（原生 navigator 的 open-type，默认 navigate）、`disabled`。支持默认、`leading`、`trailing` 静态插槽；可用且有 URL 时以原生 navigator 导航，无 URL 时用 view。禁用时只显示内容，不绑定 `@tap`，也不导航；插槽内部自带的交互仍由调用方控制。 |

用 `pnpm exec vitest run tests/e2e/ui-{text,divider,tag,card,cell}.test.ts` 验证展示组件产物。
