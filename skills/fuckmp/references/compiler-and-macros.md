# 编译器能力与组件契约（FuckMP）

## 目录

- [支持的 Vue 3 语法与宏](#支持的-vue-3-语法与宏)
- [原生组件与内联组件双模式](#原生组件与内联组件双模式)
- [表单双向绑定与原生标签](#表单双向绑定与原生标签)
- [跨层级 provide / inject 与组件通信](#跨层级-provide--inject-与组件通信)
- [不支持的 Web 特性与原生替代方案](#不支持的-web-特性与原生替代方案)

## 支持的 Vue 3 语法与宏

`fuckmp` 原生支持以下 Vue 3.5+ `<script setup lang="ts">` 能力，并在编译期静态降级：

- **Props 声明**：支持 `defineProps<Props>()`（支持同文件与跨文件 `interface` / `type` 联合字面量解析）、`withDefaults(defineProps<Props>(), { ... })` 以及响应式 Props 解构（`const { size = 'medium', disabled = false } = defineProps<Props>()`）。
- **事件与双向绑定**：支持 `defineEmits<{ change: [value: string] }>()` 与多通道 `defineModel<T>()` / `defineModel<boolean>('show', { default: false })`。调用侧写作 `v-model` 或 `v-model:show`，编译为微信自定义事件（如 `bind:updateModelValue` / `bind:updateShow`）与最小路径回写。
- **实例、插槽检测与 DOM 查询**：支持 `defineOptions({ name: '...' })`（编译期安全擦除）、组件级静态 `const slots = useSlots()`（按静态键 `slots.header` / `slots['header-extra']` 检测父级插槽传入状态，零 VDOM 消除空包裹容器）、`defineExpose({ play, validate })`、跨目录可移植 `useId()` 以及 `useTemplateRef('barEl')`（配合 `wx.createSelectorQuery().in(instance)` 测量真实节点宽高与偏移）。
- **响应式与生命周期**：支持 `ref`、`shallowRef`、`reactive`、`computed`、`watch`、`watchEffect`、`toRef`、`toRefs`；支持 Vue 生命周期（`onMounted`、`onUnmounted`）以及从 `fuckmp` 或兼容生态包（如 `fuckmp-ui/*/composable`）导入的小程序原生生命周期与静态组合式工具。

```vue
<template fmp-mode="native" :fmp-host-style="props.block ? 'display: block; width: 100%;' : ''">
  <view class="card" @tap="toggle">
    <text>{{ label }}: {{ active ? '开启' : '关闭' }}</text>
    <slot />
  </view>
</template>

<script setup lang="ts">
interface Props {
  label?: string
  block?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  label: '状态',
  block: false
})

const active = defineModel<boolean>('active', { default: false })

function toggle() {
  active.value = !active.value
}
</script>
```

## 原生组件与内联组件双模式

1. **`fmp-mode="native"`（默认自定义组件）**：
   - 生成独立微信 `Component` 四件套，并在父级 JSON `usingComponents` 自动按需注册。
   - 微信小程序中每个自定义组件默认保留 `<my-comp>` 宿主节点。若父级是 `display: flex; flex-direction: column; align-items: flex-start` 或多列栅格，宿主节点可能收缩；使用 `<template fmp-mode="native" fmp-host-style="...">` 或 `:fmp-host-style="..."` 让编译器将宿主样式下沉到调用点 `<my-comp style="...">`（支持 `+`、`-`、`*`、`/`、`%`、比较运算、三元表达式与模板字面量静态折叠和动态 ES5 拼接）。
2. **`fmp-mode="inline"`（编译期零实例内联 SFC）**：
   - 适用于纯展示、布局与排版容器（如 `NSpace`、`NFlex`、`NGrid`、`NGi`、`NLayout`、`NButtonGroup`、`NInputGroup`、`NH1`..`NH6`、`NP`、`NA`、`NHr`、`NUl`、`NOl`、`NLi`）。
   - 模板内仅使用基础原生节点或 HTML 排版语义标签（`view`、`text`、`image`、`scroll-view`、`icon`、`button`、`navigator`、`h1..h6`、`p`、`a`、`hr`、`ul`、`ol`、`li`、`slot`、`block`）及纯 prop/WXS/`$slots.<name>` 表达式，不含 `v-for` 或有状态 JS 方法。
   - 编译期直接在父级 WXML 原地展开、自动合并调用侧与组件侧动态 `:class`、折叠 `$slots.<name>` 条件并收集去重样式，不产生自定义组件实例与宿主包裹节点。

## 表单双向绑定与原生标签

- 支持小程序全量原生标签直通（`view`、`text`、`image`、`scroll-view`、`swiper`、`swiper-item`、`picker`、`picker-view`、`picker-view-column`、`page-container`、`root-portal`、`rich-text`、`canvas`、`input`、`textarea`、`button` 等），不会误判为未注册的自定义组件。
- 原生 `<input v-model="keyword" />`、`<textarea v-model="bio" />`、`<switch v-model="enabled" />`、`<slider v-model="volume" />`、`<picker-view v-model="indexes" />` 自动绑定对应的 `bindinput` / `bindchange` 并读取 `e.detail.value`。

## 跨层级 provide / inject 与组件通信

- 父子或祖孙原生组件（例如 `NForm -> NFormItem -> NInput`、`NRadioGroup -> NSpace -> NRadio`、`NTimeline -> NTimelineItem`）通过 Vue `provide(KEY, state)` / `inject(KEY, fallback)` 通信。
- `fuckmp` 自动基于微信小程序 `relations`（`ancestor` / `descendant`）建立同步级联桥接，支持 3 层及以上嵌套（即使中间穿插了 `fmp-mode="inline"` 容器也能保持连通）。

## 不支持的 Web 特性与原生替代方案

| Web / Vue 特性 | 为何不伪造模拟 | 推荐原生替代方案 |
| --- | --- | --- |
| `<Transition>` / `<TransitionGroup>` | `wx:if` 同步销毁且 `wx.nextTick` 单帧合并会丢失过渡起始帧 | 入场用 CSS `@keyframes`（`both`）；离场用 `closing` 状态机 + `setTimeout`；弹层用 `<page-container>` |
| `<Teleport to="body">` | 小程序无全局 `document.body` DOM 树 | 模态框/底部抽屉用 `<page-container>` 或脱离局部裁剪的 `<root-portal>` |
| `<KeepAlive>` / 动态 `<component :is="str">` | 微信 `usingComponents` 要求编译期静态声明组件路径 | 用 `v-if` / `v-else-if` 或 `hidden`（`v-show`）保留组件实例状态 |
| 模板内调用普通 `<script setup>` 函数 `{{ format(x) }}` | WXML 渲染层无法同步跨线程调用逻辑层 JS | 改为 `computed` 派生字段，或写在 `<script lang="wxs" module="fmt">` 中调用 `{{ fmt.format(x) }}` |

## 零编译器降级告警的三条脚本规范

1. **`defineEmits` 单载荷契约**：微信 `this.triggerEvent(name, detail)` 只接收单个 `detail` 参数；多字段事件统一封装为单对象（如 `emit('rowClick', { row, rowIndex })`）。
2. **`ref()` 字面量初始化**：微信 `Component({ data })` 在注册期求值，不要把 `props.xxx` 或其他响应式变量直接传给 `ref(...)` 初始参数；用字面量 `ref(false)` / `ref(0)` 初始化，并在 `watch(..., { immediate: true })` 或 `onMounted` 中同步。
3. **`computed` 自包含依赖**：在 `computed(() => ...)` 内直接访问 `props.*` 与 `xxx.value`，避免调用外部自定义辅助函数或全局 `Number(...)` / `String(...)` 包装器（改用 `Math.floor(x || 0)` 与 `` `${x}` ``），使编译器可 100% 静态提取精确依赖。
