# Skyline 双引擎与 WXS 红线（FuckMP）

## 目录

- [WebView 与 Skyline 双引擎共用 WXSS 铁律](#webview-与-skyline-双引擎共用-wxss-铁律)
- [WXS 视图层模块纯 ES5 规范](#wxs-视图层模块纯-es5-规范)
- [节点预算与长列表/树形结构约束](#节点预算与长列表树形结构约束)
- [原生动效与零 setData 交互实现模式](#原生动效与零-setdata-交互实现模式)

## WebView 与 Skyline 双引擎共用 WXSS 铁律

当小程序同时面向传统 WebView 与 Skyline（`glass-easel`）渲染引擎时，WXSS 必须遵守以下兼容边界：

1. **禁止使用 `currentColor`**：Skyline 对 `border-color: currentColor` 会回退渲染为纯黑 `#000000`。始终使用显式颜色或 CSS 变量（如 `var(--fmp-ui-btn-spinner-color, #18a058)`）。
2. **禁止 `display: grid` 与 `display: inline-block`**：Skyline 的 `display` 仅支持 `flex | block | none`。多列栅格统一用 `display: flex; flex-wrap: wrap` + 百分比 `width` / `flex-basis`（或直接用 `fuckmp-ui/grid` 与 `fuckmp-ui/gi`）。
3. **禁止在 `<view>` 上写单行/多行省略**：Skyline 中 `text-overflow: ellipsis` 仅对 `<text>` 节点生效（多行截断在 `<text :max-lines="lineClamp">` 上同时配合 `-webkit-line-clamp` 以兼容双引擎）。
4. **禁止圆角非均匀色边框做旋转加载圈**：Skyline 不支持 `border-radius: 50%` 同时设置不同颜色的 `border-top-color` / `border-right-color`。旋转 Spinner 统一采用 `overflow: hidden` 半圆裁剪容器 + 内部同色圆环旋转。
5. **禁止多层逗号分隔 `box-shadow`、`inset: 0` 与 `pointer-events`**：
   - `box-shadow` 仅写单层（如聚焦光环 `0 0 0 2px rgba(24, 160, 88, 0.2)`）。
   - 绝对定位铺满统一展开为 `top: 0; right: 0; bottom: 0; left: 0;`。
   - 不要在 WXSS 中写 `pointer-events: none`（会触发 WXSS 清理告警）；装饰性背景层或水印通过 `z-index` 层叠在内容下层实现不遮挡点击。
6. **动画填充模式**：Skyline 不支持 `animation-fill-mode: none | backwards`，关键帧动画统一使用 `both` 或 `forwards`。

## WXS 视图层模块纯 ES5 规范

`<script lang="wxs" module="m">` 运行在视图层独立解释器中，编写时遵守：

- 仅使用 ES5 语法：`var`、`function`、`for` 循环、`module.exports = { ... }`。
- 不使用 `const`/`let`、箭头函数、解构赋值、模板字符串 `` `...` ``、`Object.assign` 或 `Array.prototype.includes`（注意：`fuckmp` 模板自动生成的 `helpers.wxs` 已内置零正则 `.includes`/`.slice`/`.join`/`.trim` 降级，手写 WXS 仍用 `indexOf !== -1`）。
- 避免字面量正则 `/abc/`；确需正则时用 `getRegExp('pattern', 'flags')`，优先用字符扫描避免转义歧义。
- 在模板事件或属性中避免调用 `Boolean(x)`、`Number(x)`、`String(x)` 等全局包装构造器（WXML 会误当成未定义的逻辑层方法）；统一用 `!!x`、`+x`、`'' + x`。

## 节点预算与长列表/树形结构约束

对照微信官方体验评分标准：

- 单页 WXML 总节点数控制在 **1,000 个以内**，节点树深度 **< 30 层**，单父节点直接子节点 **<= 60 个**。
- **树形组件（如 `NTree`）严禁递归自引用自定义组件**：不仅会产生深层 `<n-tree>` 宿主嵌套，还会在大数据量下迅速突破节点上限。必须在 `computed` 中将当前展开的可见节点拍平为一维数组，通过 `padding-left: depth * indent` 呈现层级。
- **数据表格（如 `NDataTable`）严禁使用 HTML `<table>/<tr>/<td>`**：小程序无原生表格标签，统一使用 `<scroll-view scroll-x enable-flex>` + Flex 行列对齐。

## 原生动效与零 setData 交互实现模式

- **点击波纹 / 按压态**：优先使用原生 `<view hover-class="is-pressed" :hover-stay-time="180">` + CSS 伪元素扩散环，全程在视图层完成，**0 次** `setData`。
- **指示器与勾选态（Switch / Checkbox / Radio / Badge）**：DOM 常驻，通过 `transform: scale(...)` + `opacity` + `cubic-bezier(.4, 0, .2, 1)` 切换，避免 `wx:if` 闪烁。
- **滑动下划线与手风琴高度（Tabs / Collapse）**：在 `onMounted` 及激活项变化后通过 `useTemplateRef` / `createSelectorQuery().in(instance)` 实测目标矩形，驱动 `translate3d(x, 0, 0)` 或受控 `max-height`。
