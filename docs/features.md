# 特性与限制

FuckMP 面向微信小程序，而不是浏览器。在 Vue 3.5 基线上，优先将模板、样式和组件转换为微信原生的 `App`、`Page`、`Component` 及 WXML / WXSS / JSON。运行时只保留必要的核心和按需响应式桥接，不使用 Vue 渲染器、虚拟 DOM 或通用模板解释器。版本与详细验证见[平台基线](latest-platform-baseline.md)。

## 模板、事件与 WXS

| 写法 | 编译行为与边界 |
| --- | --- |
| 插值、静态属性、`v-bind` | 生成 WXML 文本与数据绑定。支持静态参数和可静态解析的字符串字面量参数；静态键的对象字面量可展开。不支持动态属性名、对象展开或运行时整对象绑定。 |
| `v-if / v-else-if / v-else`、`v-show` | 分别映射到 `wx:if / wx:elif / wx:else` 和反向 `hidden`。 |
| `v-for` | 支持数组及静态可判定为数值的区间（整数常量、`Number` prop、`ref<number>`、数值型 `computed` 与算术表达式均映射为 `1..N` 的 `wxsH.range`）。数组生成 `wx:for`；`:key="item.id"` 或原始值本身可映射。数组浅层对象解构会静态改写为行字段读取。不支持复合 key、索引 key、对象枚举，以及带默认值、rest 或计算键的解构。 |
| class / style | 支持字符串、对象以及受支持值组成的数组。动态值应使用已规范化的字符串，不能传任意运行时对象给编译器合并。 |
| `v-on` | 普通监听生成 `bind:`，如 `@click` → `bind:tap`。`.stop`、`.capture`、`.capture.stop` 分别生成 `catch:`、`capture-bind:`、`capture-catch:`；实际行为取决于微信事件是否支持冒泡或捕获。 |
| 事件参数 | 支持方法名、`$event`，以及可表示为 WXML 绑定的实参。动态事件名、整对象监听、`.prevent`、`.self`、`.once`、`.passive` 和按键／鼠标修饰符等不做模拟。 |
| 模板表达式 | 支持 WXML 的属性读取和基本运算。`.includes()`、`.indexOf()`、`.toString()`、`.startsWith()`、`.endsWith()`、`.slice()`、`.join()`、`.trim()` 受支持的用法（含链式调用与复杂接收者表达式）自底向上转换为 `wxsH` 调用，按需生成纯 ES5 `helpers.wxs`；也可显式声明 WXS 模块。任意 JS 调用、可选链等不等价表达式不支持。 |
| `v-html` | 映射为微信 `rich-text` 的 `nodes`，不是 DOM 注入，不执行脚本，也不渲染其中的 Vue 组件或事件；只传入可信内容。 |

**模板读取导入值**：模板读取的是页面或组件实例初始化时生成的可序列化快照，而不是对模块对象的实时引用。编译器会拒绝能静态识别的写入；即使通过 `mut(O)`、`reactive(O)` 或其他模块修改原对象而未报错，已初始化实例的视图也不会随之更新。需要更新视图时，请先复制所需数据，用本地 `ref` 或 `reactive` 保存副本，并让脚本和模板都使用该副本。

完整输出规则见[模板编译契约](native-template-contract.md)。

## 手写 WXS

可在 SFC 中用 `<wxs>`、`<script lang="wxs">` 或 `<script setup>` 默认导入 `.wxs`，用于模板表达式和原生事件。编译器会检查语法与静态依赖、改写产物路径，并处理嵌套内联的模块命名。事件修饰符及 `callMethod`、`setStyle` 的诊断示例见[手写 WXS 指南](wxs-guide.md)。

## 脚本、响应式与编译宏

| 能力 | 支持范围 |
| --- | --- |
| `<script setup>` / TypeScript | 编译可识别的顶层状态、方法和导入；微信端运行 JS。顶层 `await` 会报错，请在异步 `onLoad`（页面）或 `onMounted`（组件）中更新已声明的状态。 |
| `ref`、`reactive`、`computed` | 可编译的状态和派生值通过原生 `setData` 发布；不是把整个 Vue 响应式运行时带进小程序。 |
| 响应式工具 | 支持顶层 `shallowReactive` 和 `customRef` 初始化，以及 `shallowRef` / `triggerRef`、`toRef` / `toRefs`、`readonly` / `shallowReadonly`、`unref`、`toValue`、`isRef`、`markRaw`、`toRaw`、`nextTick` 的原生映射；`effectScope` 会在构建时拒绝。 |
| `watch` / `watchEffect` | 静态可追踪的 ref、reactive、getter 和多源数组支持原生映射；支持可静态解析的 `immediate` / `deep` / `once`、effect 变体和 `onWatcherCleanup`。通过数据依赖变更与组件 `observers` 触发，并在卸载时清理；动态源、动态配置及无法分析的依赖降级，不补轮询。 |
| 静态 composable | 可静态展开同一 SFC、相对路径 JS / TS 模块以及声明了 `fuckmp` 生态兼容（`peerDependencies.fuckmp` 或 `exports` 含 `fuckmp` 条件）的源码包所导出的状态、带静态标量默认值的形参、同步方法、定时器清理、顶层 watcher 和受支持的生命周期；支持静态初值的模块级共享状态，不等同于执行任意通用第三方 Web composable。 |
| 生命周期与 ID | 受支持的生命周期映射到微信钩子，如页面 `onMounted` 对应 `onReady`，组件对应 `ready`。`useId` 按去宿主前缀的可移植路径哈希生成跨目录稳定的原生数据 ID。 |
| 页面查询参数 | 生成页面在传给 `onLoad` 和 `this.options` 前对普通查询的字符串值做一次百分号解码，详见[页面查询参数解码](migration-guide.md#页面查询参数解码)。 |
| `defineProps` / `withDefaults` | 转为 `Component.properties`，支持可解析的内联、本地和相对路径导入类型，以及静态默认值、静态数组／对象工厂和响应式 props 解构。 |
| `defineEmits` | 提取声明事件并映射到 `this.triggerEvent`；Vue 监听器直接拿到单个 payload。原生标签的事件监听器仍收到事件对象。类型声明支持可解析的调用签名、具名元组和相对导入类型。 |
| `defineModel` / `v-model` | 默认或静态具名模型映射为属性、`update:*` 事件及写回。组件模型支持元组解构修饰符及内联同步 `get` / `set`；微信原生输入控件仍按原生规则处理 `.trim`、`.number`；不支持动态模型名。 |
| `useSlots` | 组件顶层 `const slots = useSlots()` 支持在 `<script setup>`（如 `computed`、方法）与 `<template>` 中按静态键读取插槽传入状态（如 `Boolean(slots.header)`、`slots['header-extra']`），与 `$slots.<name>` 共用编译期 `fmpSlotPresence` 布尔属性绑定，零 VDOM 开销消除空插槽包裹节点；调用 `slots.x()` 渲染 VNode、动态键、整对象传递或在页面中调用会在源码行诊断告警。 |
| `defineExpose`、`defineOptions`、`defineSlots` | `defineOptions` 静态支持 `name`（非空字符串字面量编译期擦除）与 `inheritAttrs: boolean`；其余选项与页面级 `defineExpose`、`defineSlots` 明确降级或擦除，不生成 Vue 实例、选项合并或 slots 对象代理。脚本中读取 `defineSlots` 返回值会在构建时报错。 |
| 普通模板 ref、`useTemplateRef` | 静态引用返回微信原生组件或 SelectorQuery 句柄；不提供 Vue 公开实例或 DOM。 |

每个独立分包各带一份运行时；composable 的跨页共享状态在独立分包与主包之间不共享。

## 组件、插槽与依赖注入

- **项目组件**：导入本地 `.vue` 并在模板中引用，编译器默认保留原生组件边界并生成 `usingComponents`。本地 SFC 可通过 `<template fmp-mode="inline">` 显式启用调用点内联，独立 SFC 仍作为编译入口输出。
- **插槽**：默认和静态具名插槽映射到原生 slot；需要时生成 `multipleSlots` 和 `styleIsolation: 'apply-shared'`。可静态解析的作用域插槽参数（子组件的字面量或透传调用方已绑定的 prop）会在编译期替换，然后按普通插槽输出；动态插槽名和无法静态解析的写法会降级，详见[插槽运行时边界](native-first-runtime-boundary.md#scoped-slots--dynamic-slots)。
- **`provide` / `inject`**：支持静态字符串、本地常量 Symbol（含相对导入），通过原生 `relations`（跨多层祖先/后代自动级联同步）与属性包按需透传。支持响应式值、对象字面量成员（含内联 `toRef(props, 'key', default?)`、`props.key`、`computed`、`ref`、`reactive` 与方法）、函数值、默认值和每实例求值一次的工厂默认值。注入值按只读绑定使用；需要写回时调用提供方函数或写入提供方的实时 `ref`。动态键和无法解析的插槽边界会诊断。
- **npm 包 SFC**：在包的 `exports` 公开 `.vue` 子路径，或通过静态 ESM re-export 公开组件。条件对象按声明顺序匹配 `fuckmp`、`miniprogram`、`vue`、`import`、`node`、`default`；若同时提供 Web 入口，专用条件应放在通用条件之前。编译器不执行入口代码、不绕过私有子路径，也不支持执行 CommonJS 聚合入口。
- **包组件产物**：需要实例的组件按源文件去重编译到 `__fmp_packages/`。满足静态条件的单根组件可在调用处展开为 WXML / WXSS，不注册组件或新增组件 JS。用 `fmp-mode="native"` 禁止内联，或用 `fmp-mode="inline"` 要求内联（不能安全展开则报错）。包内相对 `.vue` 导入可递归处理；可解析的 WXML 图片与 WXS 会复制，WXSS 相对资源可转为 data URI，不会复制包中的任意文件。

## 样式与项目文件

- 支持 CSS、SCSS 和 scoped 样式，编译为 WXSS；作用域标记跳过 `slot`、`block` 等控制标签。SCSS 可使用嵌套、变量和 mixin。
- 页面 scoped 样式中的 `:deep()` 静态命中子组件时，可为目标和沿途组件开启 `apply-shared`；组件里的规则跨原生子组件边界时只会发出带行号的警告，不会开启隔离共享。详见[深层选择器与样式隔离](migration-guide.md#深层选择器与样式隔离)。
- 样式表默认保留 `px`；需要统一换算为 `rpx` 时，显式开启 [`css.pxToRpx`](config-guide.md#样式单位转换csspxtorpx)。
- 脚本中可用 `import './styles.scss'` 导入样式；在 `<style lang="scss">` 内，也可用 Sass 的 `@import` 引入变量和 mixin。两种方式的例子见[转换指南](vue3_to_miniprogram_guide.md#scss-导入)。
- 全量构建扫描项目 SFC 时跳过路径中以 `_` 开头的文件或目录，适合放草稿。不要把这一规则当作监听或显式导入的排除配置。

## CLI、配置与 API

| 命令 | 用途 |
| --- | --- |
| `fuckmp create <name>` | 生成项目；可加 `--typescript` 和 `--scss`。 |
| `fuckmp build` | 构建原生工程；用 `--input`、`--output`、`--app-id` 或 `--config` 指定输入、输出、AppID 或配置文件。 |
| `fuckmp dev` | 等价于 `build --watch`，监听输入目录的 `.vue` 和 `.wxs` 新增、修改与删除。WXS 变更会更新产物、重编引用方；有 `tsconfig.json` 时也同步声明。不提供浏览器式热替换，不单独监听 SCSS。 |
| `fuckmp wxs-types [--check] <files...>` | 为静态 WXS 导出[生成 TypeScript 成员声明](wxs-guide.md#生成-wxs-成员类型)；`--check` 只检查是否最新，不修改文件。 |
| `fuckmp analyze` / `clean` / `config` | 分析项目结构、清理输出、管理配置；用各命令的 `--help` 查看选项。 |

`fmp` 是同一 CLI 的简写。不传配置文件时，CLI 默认开启压缩、关闭 sourcemap；使用 `--config` 时，显式输入的 `--minify` / `--no-minify`、`--sourcemap` / `--no-sourcemap` 可覆盖文件设置。`--clean` 会在构建前删除输出目录。脚手架项目自带 `dev`、`build`、`build:prod` 脚本。详见[配置指南](config-guide.md)。

Node.js 中从包根入口 `fuckmp` 导入 `FuckMPCompiler`（即 `Vue3MiniprogramCompiler`），或使用 `createCompiler()`、`compile()` 和 `compileFile()`。不要把 `fuckmp/runtime` 当作公共子路径；小程序运行时文件由编译器生成。

## UI 组件库与展示页

`fuckmp-ui`（独立仓库 `github:uxiew/fuckmp-ui`）是独立维护的 SFC 源码包，当前提供 129 款组件、面向 AI 的 `llms.txt` / `llms-full.txt` 语料与 131 路由演示小程序。通过 `fuckmp-ui/<组件名>` 按需导入，公开类型位于对应的 `/types` 子路径，命令式静态组合式函数位于 `/composable` 子路径（`useMessage`、`useDialog`、`useNotification`、`useLoadingBar`、`useModal`）。视觉与过渡动效对齐 Naive UI 默认主题（支持 `NConfigProvider` `theme` 与 `themeOverrides.common` 主题令牌覆盖），其中 `NSpace`、`NFlex`、`NGrid`/`NGi`、`NLayout` 系列、`NButtonGroup`、`NInputGroup` 系列、`NBlockquote` 及 `NH1`..`NH6`、`NP`、`NA`、`NHr`、`NUl`、`NOl`、`NLi` 排版组件共 24 个无状态容器走 `fmp-mode="inline"` 零实例内联（支持动态 `:class` 合并与内联模板 `$slots` 编译期折叠），其余组件保留原生组件边界。

展示页与组件开发指南位于 `uxiew/fuckmp-ui` 仓库内（本地同级联调可通过 `pnpm test:linked-ui` 一键构建并校验）。它与编译器另有的[内置虚拟入口 `fuckmp/ui`](ui-component-contract.md)不是同一套组件。

## 遇到编译降级

降级意味着没有等价的微信原生行为，不是“行为一样但性能较低”。编译器会对识别出的不支持写法发出警告，可能省略绑定、用 `null` 替换表达式或擦除宏，并在生成代码中标记降级能力。不要依赖 `Teleport`、`Suspense`、`Transition` 或 `KeepAlive` 的 Vue 运行时语义。优先把复杂表达式移到 `computed`，把跨组件行为改成原生生命周期或显式 props + 事件。

- **路径与配置**：确认输入存在、输出与输入不同，用 `--config` 指定正确文件。
- **SFC 与语义**：按诊断中的文件逐页缩小范围，先验证一个页面的模板、脚本及样式。
- **DevTools 打不开**：检查导入的是产物目录、AppID 是否符合当前项目要求。自动化冒烟另需配置 `WECHAT_IDE_CLI`，详见[自动化测试与验收](automation.md)。

更多替代写法见[迁移指南](migration-guide.md)，原生与运行时分工见[运行时边界](native-first-runtime-boundary.md)。
