# Native-first Runtime Boundary

更新时间：2026-12-30

## 决策

FuckMP 的目标是把 Vue3 SFC 编译为原生微信小程序工程，而不是在小程序中运行一套完整 Vue runtime。

架构方向固定为：**Native-first + Thin Runtime**。

- 能稳定静态转换的 Vue 能力，必须输出到原生 `wxml / wxss / js / json`。
- 运行时只作为小程序 `setData` 与 Vue3 响应式写法之间的最小桥接。
- 不允许用未实现的 runtime 模块占位来宣称支持某项 Vue 能力。

原生 `setData` 路径、detached 回调及组件行为的模拟器复现见[微信原生行为与最小复现](acceptance/wechat-native-gotchas.md#setdata-与组件)。

## 平台版本基线

当前 Vue 相关依赖基线为 peer `vue@^3.5.35`、`@vue/compiler-sfc@^3.5.48`、`@vue/reactivity@^3.5.48`；微信小程序目标保持原生 `Page / Component / WXML / WXSS / JSON`。详细记录见 `docs/latest-platform-baseline.md`。

## 当前运行时白名单

当前允许进入 `runtime-injection.js` 的能力只有：

| 能力 | 触发条件 | 说明 |
|---|---|---|
| `core` | 总是存在 | 提供初始化、`createPage/createComponent/createApp` 包装层 |
| `reactivity` | 使用 `ref/reactive/computed` | 提供当前已实现的 Proxy + `setData` 桥接 |

`<script setup>` 本身不触发响应式 runtime；只有实际使用 `ref/reactive/computed` 时才注入响应式代码。

| 能力 | 触发条件 | 说明 |
|---|---|---|
| `wxs-helpers` | 模板中使用 `.includes()` 等 JS 方法 | 生成 `helpers.wxs` 辅助模块，WXML 注入 `<wxs>` 引用 |

页面/组件生成器不得再内联旧版响应式运行时。尤其不能为了“看起来支持”而在页面 JS 中无条件输出 `watch` 轮询占位、`setDataContext` 或一套脱离 `runtime-injection.js` 的 `ref/reactive/computed` helper。

## 必须走原生编译的能力

| Vue 能力 | 目标输出 | Runtime 边界 |
|---|---|---|
| `v-if / v-else-if / v-else` | `wx:if / wx:elif / wx:else` | 不注入 template runtime |
| `v-for` | `wx:for / wx:for-item / wx:key`；数组浅层对象解构静态改写为行字段读取 | 不注入 template runtime；解构的默认值、rest 和计算键请改用普通行别名 |
| `v-bind / :prop` | 原生属性与 Mustache 表达式；静态键的对象字面量可展开 | 不注入 bind runtime；动态键、对象展开及保留键请用显式属性 |
| `v-on / @event` | `bind:*` 或 `catch:*` | 不注入 event runtime |
| `v-model` | 属性 + 事件 handler | 不注入 v-model runtime |
| `defineProps` | 内联类型、本地 interface/type alias、相对 import type 到 `Component.properties`；`props.xxx` 模板 / computed / setup 方法访问静态改写为原生 property 访问 | 不注入 component runtime |
| `withDefaults(defineProps())` | `Component.properties.value` | 不注入 component runtime |
| 响应式 props 解构 | `Component.properties.value` + 模板别名 / computed getter / 生命周期回调 / setup 方法访问静态还原 | 不注入 props runtime |
| `defineModel` | `Component.properties` + `update:*` 事件；tuple 解构读取模型修饰符；内联同步 `get` / `set` 编译为可写计算属性和原生事件转换 | 复用计算属性薄桥，不注入 v-model runtime |
| `defineEmits` | 运行时声明 / TypeScript call signature / named tuple / 本地类型 / 相对 import type 事件名提取 + `this.triggerEvent` | 不注入 event runtime |
| 本地静态 composable（同 SFC + 跨文件相对路径） | 展开为原生状态、方法、静态 watcher 和支持的生命周期；模块级状态可跨实例共享 | 复用响应式薄桥，通过 `setData` 同步仍存活的实例 |
| 响应式工具 API（`shallowRef`/`triggerRef`/`toRef`/`toRefs`/`readonly`/`shallowReadonly`/`unref`/`toValue`/`isRef`/`markRaw`/`toRaw`/`nextTick`） | 浅 ref 整体替换或手动刷新；深浅只读写入警告；原始对象、ref 工具和 `wx.nextTick`（含 Promise 回退） | 复用原生薄桥，不加载 Vue 运行时 |
| 生命周期 | Page/Component 原生生命周期 | 不注入 lifecycle runtime |
| 样式与 SCSS | `wxss` | 不注入 style runtime |
| JS 方法调用（`.includes()` 等） | `helpers.wxs` + `wxsH.xxx()` WXS 调用 | 编译时转换为 WXS，不注入 JS runtime |
| 插槽 (default / named) | 原生 `<slot>` + `multipleSlots` + `apply-shared` | 编译时自动配置 Component options |

## 明确降级或暂不宣称运行时支持

### 静态 composable 边界

支持同一 SFC 内或通过相对路径导入的本地 `.ts`/`.js` 模块中以 `useXxx` 命名的顶层同步函数/箭头函数。实参是静态标量，函数体只允许简单 `const` 声明、具名同步函数声明和顶层静态 watcher 或生命周期注册。解构调用必须以返回静态对象结束；不取返回值时可直接在 setup 顶层调用。局部状态与 watcher 仍按调用隔离。同一模块中以静态字面量初始化的模块级 `const ref` / `const reactive` 可跨实例共享；模块不会作为任意 JS 执行。

`onMounted` / `onUnmounted` 编入当前原生实例的生命周期；Page 还可静态映射 `onLoad`、`onShow`、`onReady`、`onHide`、`onUnload`、`onPullDownRefresh`（包括从 `@dcloudio/uni-app` 具名导入这些 Page hooks 的写法，不引入其运行时）。不支持动态注册、任意外部捕获或第三方 composable；编译会在调用点给出文件与行号以及替代方案。

`defineModel` 的脚本写回支持函数体内独立的 `.value` 赋值、自增和自减语句。逻辑赋值或依赖写入表达式返回值的用法会报错；不依赖 Vue model runtime。

未声明类型的 `defineModel()` 不会把父子传输值强制转换为字符串。原生 model 属性使用 `type: null`；即使声明了类型，也不会隐式转换传输值（例如静态 `count="5"` 传入字符串，传数字请用 `:count="5"`）。简写 `<Child checked />` 根据声明类型处理：`Boolean`、`boolean | string` 和 `[Boolean, String]` 传 `true`；如果 String 排在 Boolean 前，或只写了 `default: false` 而未声明类型，简写传空字符串。非 Boolean model 未传值且无显式默认值时，不依赖微信按类型补出的 `0`、空字符串或空数组。

页面和组件的表单 `v-model` 生成原生事件方法，写回普通 ref、静态响应式路径、可写 computed 或 `defineModel`。文本输入默认监听 `input`，`.lazy` 改为在 `blur` 提交；`.trim` 和 `.number` 可组合，无法转换成数字的字符串保持原值。原生选择控件监听 `change`。遍历可写响应式数组时，`row.title` 和 `rows[i].title` 通过事件 dataset 下标写回；嵌套循环携带各层下标。常量下标（`rows[0].txt`、`byId[7].name`）直接写回，非循环的动态键（`rows[idx].txt`、`byId[state.key].name`）在渲染时经 `data-fmp-model-iN` 捕获当前键。写回时按运行期容器判定：数组只接受范围内整数并产生 `rows[1].txt` 括号路径，对象接受字符串/数字键并产生 `byId.7.name` 点路径，`__proto__` 等危险键被忽略。过滤结果或被遮蔽的索引无法可靠写回时，报告文件和行号；能渲染的值仍保留单向绑定。

### `defineExpose`

原生组件通过 `wx://component-export` 将支持的 `defineExpose` 绑定公开给父组件模板 ref。父组件写入只读项不会改变子组件的值；告警包含子组件源码相对路径、公开项名称，并建议更新父级 prop 或调用公开的更新方法。页面和 App 不生成原生组件导出，仅在声明行告警。

项目内静态组件导入和静态可解析的 `defineAsyncComponent` 使用同一套分包注册：主包到普通分包、普通分包到另一普通分包生成原生 `componentPlaceholder`；不能原生注册的独立分包跨包引用在导入、loader 或组件标签所在行报错。

- 跨普通分包的 `defineAsyncComponent({ loader: () => import('./Card.vue'), loadingComponent: Loading })` 可用本地 Vue 默认导入的原生组件作为占位。占位组件须在主包或调用方所在的普通分包中；同包引用、跨包占位和额外的运行时 loader 选项不能映射，在源码行报错。
- 静态导入和未指定 `loadingComponent` 的异步导入可在 `vue3mp.config.json` 通过 `"crossPackagePlaceholder": "components/PackageLoading.vue"` 设置默认占位（路径相对输入源码目录）。默认占位必须是主包内的原生组件，不能作为自身的占位；违规在触发占位的组件引用行报错。未配置时仍使用 `view`。

验证测试：`tests/e2e/define-expose-degrade.test.ts`。

### `defineOptions`

`defineOptions` 用于在 `<script setup>` 中声明 Vue component options，并由 Vue 编译器提升到模块作用域。微信原生 `Page / Component` 没有完整 Vue options 合并等价语义，因此当前处理为**明确降级**：

- 编译产物输出 `defineOptions 降级` 注释和 option keys。
- 不生成 Vue options 合并层或额外 runtime 模块。
- 不把该能力加入 thin runtime 白名单。

验证测试：`tests/e2e/define-options-degrade.test.ts`。

### 基础 slots / named slots

微信原生组件支持基础 slot 与 named slot。当前编译器对 `<slot>` 和 `<slot name=...>` 采用**原生映射**：

- WXML 保留 `<slot>` / `<slot name="..."></slot>`。
- 检测到 slot 时，在生成的 JS 中为原生 [`Component()`](https://developers.weixin.qq.com/miniprogram/dev/framework/component-framework/slot.html#多-slot) 设置 `options.multipleSlots: true`。
- 组件 JSON 设置 `styleIsolation: 'apply-shared'`，不写入 `options.multipleSlots`。
- 不引入 Vue slots 对象、scoped slot runtime 或 template runtime 模块。

验证测试：`tests/e2e/slots-provide-inject-boundary.test.ts`。

### 递归组件

原生组件可以直接引用自身。编译器仅检查同一文件中的直接自引用：若没有 `v-if`／`v-for` 等条件分支保护，会给出源码行诊断；这不证明条件一定会终止递归，也不检查跨文件的相互递归或经插槽形成的循环。

### scoped slots / dynamic slots

Vue scoped slots 依赖 `v-slot`/`#` 接收子组件传出的 slot props，dynamic slots 依赖动态指令参数选择 slot 名。微信原生 slot 只提供基础和具名 slot，不能把子组件数据传回调用方，也不提供动态 slot 名。

**可静态解析的作用域插槽**在编译期改写：编译调用方时读取子组件 SFC 的 `<slot>` 声明，若 slot 参数（解构 `#item="{ row, count: n }"` 或 `#item="props"` 后的 `props.row`、`props['row']`）对应的子组件 slot 属性是字面量，或是透传子组件 prop 且调用方已在组件标签上绑定该 prop，则把插槽内容中的参数替换为调用方作用域中的等价表达式，然后按普通具名 slot 输出。`v-for` 别名遮蔽同名参数时不替换。

其余情况保持**明确降级**：

- 子组件 slot 属性来自内部状态、`v-bind` 对象展开、子组件源码不可读、`defineSlots` 未声明该插槽、rest/嵌套解构参数、组件标签上的具名 `v-slot` 时，输出 `作用域插槽降级: <Comp> 的插槽 "name"：...` 编译警告（含行号）并记录 `scoped slots` 能力。
- 编译产物输出 `scoped slots / dynamic slots 降级` 注释。
- 不生成 scoped slot props 分发、动态 slot 名解析或 template runtime 模块。
- 不把该能力加入 thin runtime 白名单。

验证测试：`tests/e2e/unsupported-template-boundary.test.ts`。

### `defineSlots`

`defineSlots` 主要用于 `<script setup>` 的 slot 类型提示，并在 Vue 中返回 slots 对象。当前微信原生输出不暴露 Vue slots 对象桥接，因此当前处理为**类型宏擦除 / 明确降级**：

- 编译产物输出 `defineSlots 降级` 注释。
- 调用方解析作用域插槽时读取子组件 `defineSlots<{ ... }>()` 的类型成员作为插槽名单，使用未声明的插槽会给出警告。
- 擦除仅用于类型的 `defineSlots()` 变量，不让其落入 `data`。脚本中读取其返回值会给出带行号的构建错误；请在模板中声明静态 `<slot>`。
- 不生成 `__slots`、Vue slots 对象桥接或额外 runtime 模块。

验证测试：`tests/e2e/define-slots-degrade.test.ts`。

### `provide` / `inject`

静态字符串或本地 `const KEY = Symbol(...)`（可通过相对路径导入）作为键时，`provide` / `inject` 映射为 WXML 的 `fmp-inject` 对象属性和原生 `Component.properties` / `observers`：

- 支持响应式值、静态字面量、setup 函数，以及由这些成员组成的对象字面量（如 `provide('n-checkbox-group', { value, disabled, toggle })`）；对象中的 ref / computed / `defineModel` 成员以只读 ref 形式注入，函数成员绑定到提供方实例。函数不会写入视图数据，而是由随实例释放的令牌在脚本层解析。
- 组件顶层的 `provide('k', props.x)`（含字符串字面量属性名和直接别名，如之后未重新赋值的 `let a = props.x; provide('k', a)`）提供实时只读值，与 Vue 中传入当时的值不同；`toRef(props, 'x')` 和读取 props 的只读 `computed` getter 提供实时只读 ref。直接使用动态属性名（如 `props[key]`）或在页面、`app.vue` 中使用上述映射都会在 provide 行报错。对可静态确定的只读注入值写入会在注入方写入行报错。
- `ref(props.x)`、`reactive({ n: props.x })`、可写 computed、函数等仍按各自原有的 provide 规则处理，不会因引用 props 而自动变为实时只读值。页面路由参数可在 `onLoad` 中写入预先声明并提供的 ref。
- 插槽内容（调用方模板放进 group 默认插槽的 item，含 `v-for`）通过微信原生 `relations` 取得最近的提供方：每个注入键对应一对 Behavior，提供方组件声明 `descendant`、注入方组件声明 `ancestor` 关系；`linked` / `unlinked` 时注入方重新计算，提供方数据或 properties 变化（`observers['**']`）时通知已链接的注入方，`detached` 时解除订阅。最近的 relation 优先于 `fmp-inject` 注入包，因此嵌套 group 的遮蔽与 Vue 一致。relations 不跨越组件自身的 shadow tree 根，组件自己模板中的子组件仍走注入包。没有提供方时返回声明的默认值（页面也适用）；第三个参数为 `true` 的函数默认值仅在需要时调用一次，其他函数默认值直接返回。
- 只有自身注入或需要向后代透传的组件才接收注入包；同键值以最近的提供方为准。原生注入包携带键列表，WXS 按下标遍历该列表，不使用 `for…in`。插槽内容同样接收调用方作用域的注入包，再由 relations 覆盖为更近的提供方。
- `fmpInject`（WXML: `fmp-inject`）是编译器保留属性，不能声明为用户 prop。
- App、页面和组件提供的 `reactive` 对象和 `ref` 内的对象保留原生响应式成员写入，已订阅的页面或组件会更新；传给子组件的原生注入包只携带令牌，由运行时读取提供方的状态。可静态确定提供方为 `readonly` 时，直接写入、数组变更方法、`Object.assign` 及本地函数中可追踪的参数写入在消费方源码行报错。受同一注入绑定的 `!isReadonly(value)` 分支保护的写入不报错；间接调用中无法静态追踪的写入仍由受支持的只读代理在运行时拒绝。无提供方时，本地响应式默认值由消费实例持有。
- 不生成 `di` runtime 模块，不引入完整 Vue 实例树。
- 动态键和不可静态解析的默认值表达式保持**明确降级**，输出 `provide/inject 降级` 注释和编译警告。

验证测试：`tests/e2e/slots-provide-inject-boundary.test.ts`、`tests/e2e/composition-api-native.test.ts`。

### `watch` / `watchEffect` / `onWatcherCleanup`

对可静态追踪的 `watch`（`ref`/`reactive`/getter/多源数组，支持 `immediate`/`deep`/`once`）、`watchEffect`/`watchPostEffect`/`watchSyncEffect` 与回调内 `onWatcherCleanup`/`onCleanup`，编译器将其**原生映射**为 `setData` 后的依赖快照比较 + 组件 props 原生 `observers` + `stop()` 句柄，并在 `onUnload`（Page）/ `detached`（Component）自动停止并执行清理回调：

- 不恢复旧版页面内联 `setInterval` 轮询式 `watch` helper，也不引入完整 Vue 响应式运行时。
- 只有项目中存在成功映射的 watcher 时，才在共享运行时注入一份 watcher 实现；各页面和组件只生成自己的依赖 getter 与回调。
- 默认与 `flush: 'post'` 均在 `setData` 后通过同一微任务合并（不保证与真机绘制的相对时序）；`flush: 'sync'` 同步执行。可静态识别为返回已有引用的 getter 使用 `Object.is`；其他 getter 在省略 `deep` 或设置 `deep: false` 时对数组及普通对象做浅比较。达到 16 轮更新上限会发出运行时警告。
- computed 的引用身份、视图发布与回调通知分别判定，详见 [原生 computed / watch 的变更判定](native-computed-watch-semantics.md)。
- `watch(props, cb)` 和默认深度监听的 `watch(reactiveObject, cb)` 回调收到两次求值的快照，不是 Vue 传入的同一个实时对象：`next !== prev`，两者都不等于源对象；`immediate` 首次调用的旧值仍为 `undefined`。需要比较某个 prop 的两次值时，请用 `watch(() => props.x, cb)`。
- `watch(props, cb)`、watch getter 及 computed getter 中的整体 props 读取只包含组件声明的属性（含 model），不包含原生 `data` 或内部注入字段；设置 `deep` 不改变这一范围。展开 getter 的浅监听回调参数使用各次求值时保存的顶层值，不随之后的 prop 更新而改变。对象字面量中的静态属性读取（如 `{ value: props.x }`）只跟踪读取的属性。对 setup reactive 对象的展开同样支持，默认浅比较 getter 返回的对象。
- 原生组件进入 `ready` 前，直接监听单个对象 prop 的 getter 将内容相同的原生初始副本视为同一个初值，内容变化仍通知；进入 `ready` 后使用引用比较。
- `watch` 支持内联函数、setup 顶层函数及从可打包的工具模块导入的函数。可直接监听 `defineProps` 返回的整体 props；支持静态类型断言后的监听源和仅供该监听器使用的顶层 `const` 字面量选项。子组件可用 `watch(model, cb)` 监听 `defineModel()` 返回的 ref；父组件更新 model 或子组件写入 model 时都可收到新旧值。可静态追踪的 `watchEffect` 支持通过同步 setup 函数读取依赖。
- 嵌套注册、无法静态分析的监听源或选项（含 `onTrack`/`onTrigger`）、无法追踪响应式依赖的非空 `watchEffect`、顶层独立 `onWatcherCleanup` 等不支持的形态，在调用处报告源码文件和行号，构建退出 `1`；不再生成降级注释或仅告警后省略监听器。

验证测试：`tests/e2e/composition-api-native.test.ts`、`tests/e2e/watcher-degrade.test.ts`。

### 其它响应式工具与 Composition API 边界

顶层 `shallowReactive` 初始化只代理第一层；内层原地修改不会主动发布到视图。`effectScope` 不生成运行时作用域，调用时报构建错误；可以使用顶层 `watch` / `watchEffect` 及其停止函数。

顶层 `const name = customRef(factory)` 每实例执行一次工厂；`track()` 供原生监听器记录依赖，`trigger()` 通过 `setData` 发布当前值。其它调用形态在构建时报错。

组件顶层 `const slots = useSlots()` 支持在 `<script setup>`（如 `computed`、方法）与 `<template>` 中按静态属性名读取插槽是否由父级传入（如 `slots.header`、`slots['header-extra']`），与模板 `$slots.<name>` 共用编译期生成的 `fmpSlotPresence` 属性与 `observers.fmpSlotPresence`，不生成运行时 VNode 渲染器或 slots 代理；对 `slots.header()` 函数调用、动态键、整对象传递或在页面中调用 `useSlots()` 会输出带源码行号的诊断告警。

`getCurrentScope`、`onScopeDispose`、`getCurrentInstance`、`isReactive`、`isReadonly`、`onErrorCaptured`、`onRenderTracked`、`onRenderTriggered`、`onServerPrefetch` 以及非静态解构 `toRefs` / 动态键 `toRef` 依赖完整 Vue 运行时语义，当前保持**显式编译警告**且不污染原生 `data`。

验证测试：`tests/e2e/composition-api-native.test.ts`、`tests/e2e/ui-coevolution-llms.test.ts`。

### SFC attrs、class 和 style

- 对项目内可静态定位的单根 SFC，未声明为 prop 的标量属性下传到根；父级提供的值覆盖根上同名属性。原生组件边界使用按属性生成的 property，不传递通用 attrs 对象。声明的 emit 不当作根监听器转发。
- class 顺序为根自身的静态 class、动态 class、调用方 class；使用微信原生 `externalClasses` 跨组件边界。style 顺序同样先根后调用方，以 CSS 层叠为准。动态 style 数组中的同名属性后写覆盖；对象键支持 camelCase，非零长度数值补 `px`，无单位属性和 CSS 自定义属性不补单位。
- 未声明的监听器经根转发；同一事件先运行根自己的处理器，再向父级转发一次。组件使用处的 `.capture` / `.stop` 只能作用于转发事件，不能控制内部原生事件，会给出警告。
- `defineOptions({ inheritAttrs: false })` 禁用隐式下传。组件内 `const attrs = useAttrs()` 支持静态读取 `class`、`style`、`id`、`title`、`role`、`aria-*` 和 `data-*`，不提供可枚举的对象、动态键或监听器。多根、运行时组件及外部原生组件不走静态 SFC 根透传。
- 模板可用 `$attrs.n` 或 `$attrs['custom-key']` 读取父组件传入的静态非 prop 属性；即使组件有多个根或关闭了隐式下传，也可以读取。动态键、整对象（包括 `v-bind="$attrs"`）、监听器和原生保留键会在源码位置报告降级；需要这类映射时请改用显式 prop 或事件。

### `useId`

Vue 3.5 `useId` 用于生成应用内唯一、SSR 与客户端渲染稳定一致的 ID，并可通过 `app.config.idPrefix` 配置应用级前缀。微信小程序原生目标没有 SSR/hydration 流程；对常见模板 `:id` / `:for` 绑定，当前处理为**原生映射**：

- 编译产物输出 `useId 原生映射` 注释和变量名。
- `useId()` 变量写入稳定 `data` id，模板继续使用 `{{fieldId}}` 等原生数据绑定。
- 组件产物在 `attached` 中追加实例级唯一后缀，避免同一组件多实例的 id 冲突。
- 不生成 `__useId`、`app.config.idPrefix` 或 SSR/hydration 伪 runtime。

验证测试：`tests/e2e/use-id-native.test.ts`。

### `useTemplateRef`

静态 `ref="target"` 可绑定 `const target = ref(null)` 或 `const handle = useTemplateRef('target')`。编译器保留用户的 id 和 class，并添加供微信原生查询使用的 class：

- 对独立小程序组件，`.value` 是 `selectComponent` 的返回值；`v-for` 中的静态 ref 则返回 `selectAllComponents` 查询得到的数组。跨组件数据流优先用 props/emits。
- 对微信原生元素，`.value` 是带 `selector` 和 `query()` 的句柄。比如用 `handle.value?.query()?.boundingClientRect(callback).exec()` 查询布局，不能调用 DOM API。
- 初次查询在原生 ready 时执行，有模板 ref 的 SFC 会在查询完成后执行 `onMounted`；`await nextTick()` 等待本批渲染及查询。被 `v-if` 移除的引用及卸载后的引用为 `null`。
- 跨分包占位不是模板 ref 的值。真实组件 ready 后通知父级重新查询，在值变化时更新依赖它的 computed 和 watcher，不轮询。未加载时读到 `null`；已有原生节点的 ref 仍通过原生查询读取。不要手动给绑定模板的 ref 写 `.value`：ready 后的查询结果优先。
- `v-for` 中的静态 ref（包括 `useTemplateRef`）在 ready 后按原生查询顺序返回数组；条件节点消失、列表变更或跨分包组件替换后会重新查询，没有匹配项时返回空数组。原生元素的句柄按渲染位置查询。嵌套循环请使用互不遮蔽的索引变量。
- 同名 ref 放在同一循环的 `v-if` / `v-else` 分支上时，结果按分支分组，每组内保留原生查询顺序，不按行交错。例如三行依次命中 A、B、A 时得到 `[A1, A3, B2]`。若循环内外共用一个名字，编译器会告警，数组只包含循环内的引用；请分开命名。
- 句柄只用于脚本，不同步至 WXML data。动态 key、动态或函数引用及无独立原生节点的标签会产生带行号的降级诊断；需要这些形态时可直接使用原生选择器。

验证测试：`tests/e2e/use-template-ref-native.test.ts`。

### `Transition` / `KeepAlive`

Vue `<Transition>` 负责进入/离开阶段的 class、hook 与时序管理；`<KeepAlive>` 负责缓存非激活组件实例状态。微信原生输出当前没有 Vue 过渡状态机或组件缓存等价桥接，因此当前处理为**明确降级 / 不宣称支持**：

- 编译产物输出 `transition / keep-alive 降级` 注释。
- 不生成 transition state machine、keep-alive cache 或额外 runtime 模块。
- 不把该能力加入 thin runtime 白名单。

验证测试：`tests/e2e/unsupported-template-boundary.test.ts`。

### 仍不宣称支持

上述明确降级能力即使可以在源码中被识别，也不能仅靠 runtime 模块名宣称支持。后续若要更新支持状态，必须先有明确的原生编译方案或真实运行时实现，并补充对应 e2e/fixture 证明。

## 回归约束

当前测试已固化以下边界：

- `RuntimeBundler.getRequiredModules()` 只返回 `core` 或 `core + reactivity`。
- 模板指令、事件、生命周期、props/emits、`defineProps<T>()` 命名空间访问、`defineModel`、`withDefaults`、响应式 props 解构、`defineExpose` 降级、`defineOptions` 降级、`defineSlots` 降级、`watch/watchEffect/onWatcherCleanup` 降级、`useId` 原生映射、`useTemplateRef` 降级、基础 slots 映射、scoped/dynamic slots 降级、transition/keep-alive 降级、`provide/inject` 降级不会引入 `template/event/lifecycle/component/di` 等伪模块。
- `RuntimeInjectionGenerator` 不会因为 `<script setup>` 本身生成 `ref/reactive/computed` runtime。
- `PageGenerator` 不会给静态页面内联旧版响应式 runtime，也不会输出 `setInterval` 轮询式 `watch` 占位。

相关测试：

- `tests/runtime-injection.test.ts`
- `tests/compiler/runtime-injection-generator.test.ts`
- `tests/e2e/thin-runtime-page-output.test.ts`
- `tests/e2e/define-props-type-based.test.ts`
- `tests/e2e/typed-emits.test.ts`
- `tests/e2e/native-v-model.test.ts`
- `tests/e2e/with-defaults-props.test.ts`
- `tests/e2e/reactive-props-destructure.test.ts`
- `tests/e2e/define-expose-degrade.test.ts`
- `tests/e2e/define-options-degrade.test.ts`
- `tests/e2e/define-slots-degrade.test.ts`
- `tests/e2e/slots-provide-inject-boundary.test.ts`
- `tests/e2e/watcher-degrade.test.ts`
- `tests/e2e/composition-api-native.test.ts`
- `tests/e2e/use-id-native.test.ts`
- `tests/e2e/use-template-ref-native.test.ts`
- `tests/e2e/unsupported-template-boundary.test.ts`

## 后续开发顺序

1. 继续补齐静态编译能力矩阵时，优先选择能稳定落到原生 `Page / Component / WXML / WXSS / JSON` 的能力。
2. 每个能力必须先有 fixture/e2e 测试，再实现转换。
3. 只有当静态编译无法表达，且存在真实实现时，才允许扩展 thin runtime 白名单。
