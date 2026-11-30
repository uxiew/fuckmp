# 真实项目迁移指南

更新时间：2026-06-07

本文面向已有 Vue3 项目或小程序项目迁移到 FuckMP 的场景。迁移目标是把 Vue3 SFC 编译为原生微信小程序 `Page / Component / WXML / WXSS / JSON`，架构边界保持 **Native-first + Thin Runtime**：能静态映射的能力输出原生小程序代码，无法等价映射的 Vue runtime 语义必须明确降级，不用伪 runtime 冒充支持。

## 适用范围

适合迁移：

- 页面和组件主要使用 Vue3 SFC、`<script setup lang="ts">`、`ref` / `reactive` / `computed`。
- 交互能映射到微信原生事件、属性、生命周期和组件通信。
- 可接受不可静态追踪的 watcher、动态依赖注入、不可静态解析的作用域插槽、动态插槽名、`Transition`、`KeepAlive` 等能力按文档明确降级。

不适合直接迁移：

- 强依赖浏览器 DOM、Vue Router、Vue runtime 插件生态或 SSR hydration 的项目。
- 依赖 Vue template ref public instance、Teleport、Suspense 或复杂动态组件缓存语义的页面。

## 迁移步骤

### TouchWX 专项顺序

TouchWX 旧工程必须先迁移 `_original`，再迁移真实应用：

1. 运行 `pnpm exec tsx scripts/migrate-touchwx-original.ts`，生成 `examples/touchwx-original-migrated`。
2. 运行 `pnpm vitest run tests/e2e/touchwx-original-migration-acceptance.test.ts`，从仓库内快照验证 4 个 scaffold 页面、41 个原始组件和缺失引用补位组件可完整编译。如需同时验收重新迁移，运行 `TOUCHWX_ORIGINAL_ROOT=/path/to/touchwx/_original pnpm vitest run tests/e2e/touchwx-original-migration-acceptance.test.ts`；该用例只在临时目录重新生成，不修改快照。
3. `_original` 通过后，才继续运行 `scripts/migrate-touchwx.ts` 迁移 `/Users/bing/Workspace/touchwx/touchwx`。

1. **建立迁移分支和基线**
   - 保留原项目可运行分支。
   - 记录当前页面列表、组件依赖、全局样式、接口 mock 与运行截图。
   - 先选择一个低风险页面做纵向切片，不要一次迁完整应用。

2. **对齐目录结构**
   - 应用入口使用 `app.vue`。
   - 页面放入 `pages/**.vue`。
   - 组件放入 `components/**.vue`。
   - 以 `_` 开头的文件或目录会被跳过，可用于草稿和迁移中间态。

3. **接入配置**
   - 新建 `vue3mp.config.js`，至少配置 `input`、`output`、`appId`。
   - 推荐先保持 `minify: false` 与 `sourcemap: true`，便于对照生成产物。
   - CLI 构建使用 `fuckmp build --config vue3mp.config.js`，开发监听使用 `fuckmp dev --config vue3mp.config.js`。

4. **迁移页面模板**
   - `div/span/img/a` 等常见标签会映射到 `view/text/image/navigator`。
   - `v-if`、`v-for`、`:prop`、`@click`、`@input` 等会优先编译为 WXML 原生属性和事件。
   - 模板中显式传入的普通参数可通过 `data-*` / dataset 传递；`defineEmits` 声明的事件直接把 payload 交给父级监听器。

5. **迁移脚本逻辑**
   - 优先使用 `<script setup lang="ts">`。
   - 保留 `ref` / `reactive` / `computed`，它们由 thin runtime 的响应式桥接处理。
   - `defineProps`、`defineEmits`、`defineModel`、`withDefaults` 和响应式 props 解构已走原生映射。
   - 对明确降级能力，改写为小程序原生生命周期、事件回调或显式状态流。

6. **迁移样式**
   - 保留 `style lang="scss"` 与基础 `@import`。
   - 样式单位和 scoped 选择器由编译器处理。
   - 浏览器专属 CSS、复杂选择器或 DOM 伪类需要改为小程序可支持写法。

7. **编译与对照产物**
   - 运行 `pnpm type-check`、`pnpm test:run`、`pnpm build`。
   - 对照 `dist/**/*.wxml`、`dist/**/*.js`、`dist/**/*.json` 与原页面行为。
   - 真实示例可参考 `examples/real-miniprogram`。

8. **DevTools 验收**
   - 默认测试不启动微信开发者工具。
   - 已配置微信开发者工具 CLI 时，可运行：

```bash
WECHAT_IDE_CLI=/Applications/wechatwebdevtools.app/Contents/MacOS/cli \
FUCKMP_REAL_DEVTOOLS_SMOKE=1 \
pnpm test:real-devtools
```

该命令会先编译 `examples/real-miniprogram`，再调用 DevTools 自动化入口。真实业务项目仍需要合法 AppID、登录态和项目配置。

## 升级到第 7 期：不兼容变更与样式隔离

- **样式表默认保留 `px`。** 旧项目若依赖 `px → rpx` 随屏宽缩放，请设置 `"css": { "pxToRpx": true }`，或把需要缩放的尺寸直接写成 `rpx`。建议在不同屏宽下复查布局。详见[样式单位配置](config-guide.md#样式单位转换csspxtorpx)。
- **父级监听器直接收到 `defineEmits` 事件的 payload。** 编译器会从微信事件的 `event.detail` 取出 payload，再调用 Vue 监听器。原生标签的事件（如 `<input @input="onInput" />`）仍传递微信事件对象。一个自定义事件只支持一个 payload；需要传多个值时，请合并成对象或数组。

例如子组件调用 `emit('pick', { id: 1 })`，父组件仍写 `<Child @pick="onPick" />`，只需要改监听器：

```ts
// 旧版：参数是微信事件对象
function onPick(event: { detail: { id: number } }) {
  selectedId.value = event.detail.id
}

// 新版：参数就是 emit 传入的对象
function onPick(payload: { id: number }) {
  selectedId.value = payload.id
}
```

### 深层选择器与样式隔离

在 `<style scoped>` 中，`:deep()` 会生成带当前 SFC 作用域类名的后代选择器。如果选择器能静态匹配直接子 SFC 模板中的元素，编译器会把命中组件产物的 `styleIsolation` 从默认的 `isolated` 改为 `apply-shared`。这也适用于编译成原生组件的 npm 包 SFC；不会为未命中的兄弟组件、孙组件或同一 SFC 内的普通节点打开组件隔离。

`apply-shared` 是整个组件的设置，不只在写了 `:deep()` 的页面生效。若 A 页让某个组件切换到 `apply-shared`，B 页使用同一组件也会走这份设置；匹配的 `app.wxss` 和 B 页非 scoped 样式都可能影响该组件。普通 scoped 规则仍受各自的作用域限制。迁移时请检查所有引用该组件的页面，尤其是使用了同名通用类的页面。

未由编译器控制的原生组件不会被打开。若要阻止某个子组件被自动打开，可在[组件配置](config-guide.md#styleisolation-选项)中显式声明 `isolated`；遇到隔离边界时查看带文件和行号的编译警告。依赖动态 class 或跨多级组件的选择器不要假设会被静态命中，可按 [DevTools 验收步骤](acceptance/devtools-acceptance.md)复查。

## 常见构建失败排查

`fuckmp build` 返回编译错误时会追加 `诊断建议`，迁移项目优先按以下方向处理：

- **输入/输出路径**：检查 `--input`、`--output` 或 `vue3mp.config.js` 中的 `input/output`，确认源码目录存在、输出目录可写，且二者不是同一路径。
- **明确降级能力**：如果错误或生成产物提示 `defineExpose`、`watch/watchEffect/onWatcherCleanup`、`provide/inject`、`useTemplateRef`、`Transition/KeepAlive` 等能力降级，不要继续补伪 runtime；应迁移为微信原生生命周期、事件回调、computed 派生状态或显式 props/emits 状态流。
- **AppID / DevTools**：`AppID 不合法` 或 `invalid appid` 说明当前项目配置不满足真实 DevTools/真机验收；请配置合法微信小程序 AppID，并确认 `WECHAT_IDE_CLI` 指向微信开发者工具 CLI。
- **SFC 语法**：遇到 `SFC 验证失败`、`Unexpected token` 等错误时，先缩小到一个页面/组件，检查 `<template>`、`<script setup lang="ts">` 和 `<style>` 是否完整合法。

## Vue3 特性迁移策略

| Vue3 能力 | 迁移策略 |
|---|---|
| `<script setup>` / TypeScript | 直接保留，按最新 Vue SFC 编译入口解析。 |
| `ref` / `reactive` / `computed` | 保留；按需注入 `reactivity` 桥接。 |
| `defineProps<T>()` | 保留；映射到 `Component.properties`。 |
| `defineEmits` | 保留；发送方映射到 `this.triggerEvent`，接收方直接拿到 payload。 |
| `defineModel` / 组件 `v-model` | 保留；输出属性绑定、input/change handler 与 `update:*` 事件。 |
| `withDefaults(defineProps())` | 保留静态默认值；写入 `Component.properties.value`。 |
| 响应式 props 解构 | 保留；默认值和别名会静态映射到原生 prop。 |
| 基础 slots / named slots | 保留；映射到微信原生 slot。 |
| `useId` | 可保留；映射到稳定原生 data id。 |
| `defineExpose` / `defineOptions` / `defineSlots` | 会明确降级；不要依赖其 Vue runtime 行为。 |
| `watch` / `watchEffect` / `onWatcherCleanup` | 可静态追踪的写法保留；动态来源或配置改成显式事件、生命周期或 computed 派生状态。 |
| `provide` / `inject` | 静态字符串或本地常量 Symbol 可沿原生组件链透传；动态键或不可达注入改用 props/emits 或显式状态。 |
| 作用域插槽／动态插槽 | 可静态解析的作用域插槽参数在编译期替换；无法静态解析的参数改用 props + 事件，动态插槽名改为固定名称。 |
| `Transition`、`KeepAlive` | 不宣称支持；改为原生条件渲染、CSS 状态或业务状态管理。 |

完整能力矩阵见 `docs/latest-platform-baseline.md`，runtime 边界见 `docs/native-first-runtime-boundary.md`。

## 版本兼容策略

当前基线：

- `vue@3.5.35`
- `@vue/compiler-sfc@3.5.35`
- `@vue/reactivity@3.5.35`

兼容原则：

1. Vue 相关依赖按同一个 minor/patch 基线一起升级，避免 SFC compiler、runtime peer 与 reactivity bridge 漂移。
2. `package.json`、`pnpm-lock.yaml`、`README.md`、`docs/latest-platform-baseline.md`、`docs/native-first-runtime-boundary.md` 和 `docs/TODO.md` 必须同步更新。
3. 升级前先用 `pnpm view vue version`、`pnpm view @vue/compiler-sfc version`、`pnpm view @vue/reactivity version` 校准当前最新版本。
4. 升级后必须跑 `pnpm type-check`、`pnpm test:run`、`pnpm build`、`git diff --check`。
5. 如果 Vue 新特性无法稳定映射到微信原生能力，应先进入“明确降级”状态，不能加入 thin runtime 白名单。

## 验证清单

迁移一个真实页面前后建议逐项检查：

- [ ] 页面和组件能被扫描到，输出 `.js/.json/.wxml/.wxss`。
- [ ] `app.json` 页面路径与组件 `usingComponents` 正确。
- [ ] WXML 中没有残留浏览器标签或 Vue-only 指令。
- [ ] JS 中没有残留 `defineProps()`、`defineModel()`、`defineExpose()` 等编译时宏调用。
- [ ] `defineEmits` 声明事件的 Vue 监听器直接读取 payload，不再访问 `event.detail`。
- [ ] 原生 input/change 事件从 `event.detail.value` 获取值。
- [ ] `runtime-injection.js` 只包含 `core` 和必要的 `reactivity`，没有伪 template/event/lifecycle/component/di 模块。
- [ ] `pnpm type-check` 通过。
- [ ] `pnpm test:run` 通过。
- [ ] `pnpm build` 通过。
- [ ] 必要时运行 `pnpm test:real-devtools` 做 opt-in DevTools 验收。

## 回滚建议

- 每次只迁移一个页面或一个组件族，保留原页面截图和输入数据。
- 迁移提交应按页面/能力拆分，避免混合大提交。
- 如果生成产物与预期不一致，优先回滚最近迁移提交，而不是在生成代码中手改。
- 对无法原生映射的 Vue 能力，先回退到明确业务状态流或小程序原生 API，再继续迁移其它页面。
