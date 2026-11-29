# Latest Platform Baseline

更新时间：2026-06-06

## 当前基线

本项目的目标基线是：使用当前最新 Vue 3 SFC 编译能力，输出原生微信小程序工程。

| 范围 | 当前采用 | 事实来源 |
|---|---:|---|
| Vue runtime / peer | `vue@3.5.35` | `peerDependencies.vue` + `pnpm view vue version` |
| Vue SFC compiler | `@vue/compiler-sfc@3.5.35` | `dependencies.@vue/compiler-sfc` + `pnpm view @vue/compiler-sfc version` |
| Vue reactivity bridge | `@vue/reactivity@3.5.35` | `dependencies.@vue/reactivity` + `pnpm view @vue/reactivity version` |
| 微信小程序目标 | 原生 `Page / Component / WXML / WXSS / JSON` | 微信开放文档 |

## Vue 3.5 编译能力约束

基于 Vue 官方 `<script setup>` API，当前需要纳入能力矩阵的宏包括：

- `defineProps`
- `defineEmits`
- `defineModel`
- `withDefaults`
- `defineExpose`
- `defineOptions`
- `defineSlots`
- 基础 slots / named slots
- scoped slots / dynamic slots
- `provide` / `inject`
- `Transition` / `KeepAlive`
- 响应式 props 解构（Vue 3.5+）
- `useTemplateRef`（Vue 3.5+）
- `useId`（Vue 3.5+）
- `watch` / `watchEffect` / `onWatcherCleanup`（Vue 3.5+ watcher cleanup）

`tests/parser/sfc-parser-latest-vue.test.ts` 用于确认这些宏可以通过 `@vue/compiler-sfc` 的 `compileScript` 入口处理。该测试只证明“最新 Vue SFC 编译入口兼容”；原生小程序语义转换必须以对应 e2e/回归测试为准。

## 当前已验证的原生映射状态

| Vue 3.5 能力 | 当前状态 | 原生输出/降级策略 | 主要验证 |
|---|---|---|---|
| `defineProps` type-based declaration | 已原生映射 | 从内联 TypeScript props、本地 interface/type alias 与相对 import type 推断 `Component.properties`，并将 `props.xxx` 模板 / computed / setup 方法访问静态改写为原生 property 访问；未解析类型引用不生成假 props | `tests/e2e/define-props-type-based.test.ts` |
| `defineEmits` type-based declarations | 已原生映射 | 从 TypeScript call signature、named tuple、本地 interface/type alias 和相对 import type 提取事件名；未解析类型引用不生成假事件 | `tests/e2e/typed-emits.test.ts` |
| `defineModel` + 组件 `v-model` | 已原生映射 | 子组件生成 `Component.properties`、input handler 和 `this.triggerEvent('update:*')`；父级生成属性绑定与 `bind:update:*` 回写 handler；`defineModel` tuple 解构配合 `v-model.trim/.number` 复用原生输入修饰符 handler | `tests/e2e/native-v-model.test.ts` |
| `withDefaults(defineProps())` | 已原生映射 | 静态默认值和数组/对象 factory 静态返回值写入 `Component.properties.value` | `tests/e2e/with-defaults-props.test.ts` |
| Vue 3.5 响应式 props 解构 | 已原生映射 | 解构默认值合并到 `Component.properties`；模板、computed getter、生命周期回调和 setup 方法中的局部别名静态还原为原始 prop 名 | `tests/e2e/reactive-props-destructure.test.ts` |
| `defineExpose` | 明确降级 | 微信原生目标无 Vue template ref public instance 等价语义；产物输出降级注释和 exposed keys，不生成运行时桥接 | `tests/e2e/define-expose-degrade.test.ts` |
| `defineOptions` | 明确降级 | 微信原生目标无完整 Vue component options 合并等价语义；产物输出降级注释和 option keys，不生成运行时桥接 | `tests/e2e/define-options-degrade.test.ts` |
| `defineSlots` | 类型宏擦除 / 明确降级 | 当前不暴露 Vue slots 对象桥接；产物输出降级注释并擦除 `defineSlots()` 变量，不生成运行时桥接 | `tests/e2e/define-slots-degrade.test.ts` |
| 基础 slots / named slots | 已原生映射 | `<slot>` 与 `<slot name=...>` 保留为微信原生 slot；生成的 JS 在 `Component()` 选项中启用 `options.multipleSlots`，组件 JSON 保留 `styleIsolation: 'apply-shared'` | `tests/e2e/slots-provide-inject-boundary.test.ts` |
| scoped slots / dynamic slots | 明确降级 / 不宣称支持 | Vue slot props 分发和动态 slot 名依赖 Vue slots 语义；产物输出降级注释，不生成 scoped/dynamic slots runtime 或 template runtime | `tests/e2e/unsupported-template-boundary.test.ts` |
| `provide` / `inject` | 静态父子原生映射 / 动态形态明确降级 | 可静态确定的字符串 key `provide` + 组件 `inject` 映射为父模板 WXML `__inject_*` 属性透传与子组件原生 `properties` + `observers`（支持默认值）；动态 key、Symbol key 与页面级 `inject` 保持显式降级与 warning | `tests/e2e/slots-provide-inject-boundary.test.ts`、`tests/e2e/composition-api-native.test.ts` |
| `Transition` / `KeepAlive` | 明确降级 / 不宣称支持 | Vue 过渡状态机与组件缓存状态依赖 Vue runtime；产物输出降级注释，不生成 transition/keep-alive runtime | `tests/e2e/unsupported-template-boundary.test.ts` |
| `watch` / `watchEffect` / `onWatcherCleanup` | 原生映射 / 不可追踪形态明确降级 | 可静态追踪的 `watch`（`ref`/`reactive`/getter/多源数组、`immediate`/`deep`/`once`）、`watchEffect`/`watchPostEffect`/`watchSyncEffect` 与 `onWatcherCleanup` 映射为 `setData` 后依赖比较、组件 props 原生 `observers`、`stop()` 句柄及 `onUnload`/`detached` 自动清理；动态源、动态 options 或无静态依赖形态保持显式降级与 warning | `tests/e2e/composition-api-native.test.ts`、`tests/e2e/watcher-degrade.test.ts` |
| 响应式工具 API（`shallowRef`/`toRef`/`toRefs`/`readonly`/`unref`/`toValue`/`isRef`/`markRaw`/`toRaw`/`nextTick`） | 原生映射 / 不支持 API 明确降级 | 上述工具 API 静态降级为原生 `ref`/`computed`/表达式与 `wx.nextTick`（含 Promise 回退）；`shallowReactive`/`shallowReadonly`/`triggerRef`/`customRef`/`effectScope`/`getCurrentInstance`/`useSlots`/`useAttrs`/`onErrorCaptured` 等保持显式 warning 降级 | `tests/e2e/composition-api-native.test.ts` |
| 本地 composable 模块（同 SFC + 跨文件相对路径） | 静态展开 | 支持同 SFC 与相对路径本地 `.ts`/`.js` 模块导出的静态 composable（`ref`/`shallowRef`/`reactive`/`computed`/同步方法）；第三方包或动态实现显式报错 | `tests/e2e/composition-api-native.test.ts`、`tests/e2e/native-script-contract.test.ts` |
| `useId` | 已原生映射 | 非 SSR 微信原生目标下编译为稳定 `data` id；组件实例在 `attached` 中追加实例级唯一后缀，不生成 ID runtime 模块 | `tests/e2e/use-id-native.test.ts` |
| `useTemplateRef` | 明确降级 | 微信原生目标无 Vue template ref / DOM 或组件实例等价桥接；产物输出降级注释和 template refs，不生成运行时代理 | `tests/e2e/use-template-ref-degrade.test.ts` |

## 原生微信小程序输出约束

原生输出必须继续以微信官方能力为目标：

- 页面使用 `Page(Object)`，包含 `data`、生命周期和事件处理函数。
- 组件使用 `Component(Object)`，包含 `properties`、`data`、`observers`、`methods` 和组件生命周期。
- 模板使用 WXML 的数据绑定、列表渲染和条件渲染。
- 事件使用 WXML 事件系统。

## 后续能力推进顺序

1. 已完成：`defineProps<T>()` 内联类型、本地 interface/type alias、相对 import type 与 `props.xxx` 命名空间访问原生映射。
2. 已完成：`defineModel` + `v-model` 原生闭环。
3. 已完成：`withDefaults(defineProps())` 默认值原生映射。
4. 已完成：Vue 3.5 响应式 props 解构默认值与别名映射。
5. 已完成：`defineExpose` 在微信原生目标下明确降级。
6. 已完成：`defineOptions` 在微信原生目标下明确降级。
7. 已完成：`defineSlots` 在微信原生目标下类型宏擦除 / 明确降级。
8. 已完成：基础 slots / named slots 原生映射，scoped/dynamic slots 明确降级。
9. 已完成：`provide/inject` 静态父子组件范围原生映射（动态/Symbol key 与页面级 `inject` 保持显式降级）。
10. 已完成：`Transition` / `KeepAlive` 在微信原生目标下明确降级。
11. 已完成：`watch/watchEffect/watchPostEffect/watchSyncEffect` 与 `onWatcherCleanup` 在可静态追踪范围内原生映射为 `setData` 依赖比较 + `observers` + `onUnload`/`detached` 清理（不可静态追踪形态保持显式降级）。
12. 已完成：Vue 3.5 `useId` 在微信原生目标下原生稳定 ID 映射。
13. 已完成：Vue 3.5 `useTemplateRef` 在微信原生目标下明确降级。
14. 已完成：跨文件本地 composable 模块静态展开，以及 `shallowRef`/`toRef`/`toRefs`/`readonly`/`unref`/`toValue`/`isRef`/`markRaw`/`toRaw`/`nextTick` 原生映射（不支持的 Composition API 保持显式 warning 降级）。

补充约束：不得恢复旧版 `setInterval` 轮询式 `watch` helper，也不得引入完整 Vue 响应式运行时；`runtime-injection.js` 白名单仍保持 `core` 与按需 `reactivity`。

## 参考链接

- Vue `<script setup>` API: https://vuejs.org/api/sfc-script-setup
- 微信 WXML: https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxml/
- 微信事件系统: https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxml/event.html
- 微信 Page 构造器: https://developers.weixin.qq.com/miniprogram/dev/reference/api/Page.html
- 微信 Component 构造器: https://developers.weixin.qq.com/miniprogram/dev/reference/api/Component.html
