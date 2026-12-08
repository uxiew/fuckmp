# Vue 3 DX 验收探针

这些源码保留 Vue 3 原始写法，包含刻意不支持的示例。已有 E2E 检查个别编译契约；本工程补充多页面共存以及微信原生交互，不重复编写同一组模拟 API 的断言。

在仓库根目录构建，导入 `test-output/dx-parity`，按[验收流程](../../../docs/acceptance/devtools-acceptance.md)实跑：

```sh
pnpm build
node dist/cli/index.js build --input tests/fixtures/dx-parity/src --output test-output/dx-parity --app-id touristappid
```

首页没有入口的探针可通过 DevTools 编译模式直接打开对应路径。不要改生成的 WXML/WXSS/JS 绕开失败。

| # / 路径与 Vue 写法 | Vue 3 预期 | 验收方式 |
| --- | --- | --- |
| 1 `pages/css`：px、1px border | 单位不随视口改写 | 查生成 WXSS 并观察不同宽度边框。 |
| 2 `pages/css`：scoped、对象/数组 class/style | 样式局部生效并随状态更新 | 点 Toggle CSS，检查对象和数组两行。 |
| 3 `pages/css`：`:deep(.inner)` | 子组件文字为绿 | 查 WXSS、子组件颜色及源行诊断，记录隔离边界。 |
| 4 `pages/css`：CSS `v-bind(tone)`、app `:root` | 绑定随 tone 变；主题变量跨 SFC | 点 Toggle CSS，检查两行颜色。 |
| 5 `pages/state`：命名 click、stop | click 执行；stop 不冒泡 | 点 Update state、Named stop，看父子计数。 |
| 6 `pages/state` 行内赋值、`pages/forms` 同事件 v-model 与行内处理器 | 两个监听都执行 | 点 Toggle visibility；键入 Ada，看输入回写与计数。 |
| 7 `pages/state`：once、prevent | 每个 once 只执行一次；prevent 保留处理器并阻止默认动作 | 新实例连点两种 Once 各两次、两种 Prevent 各一次；区分有无原生默认动作。 |
| 8 `pages/forms`：input/textarea、defineModel | 双向绑定 | 修改三个字段，看模型最终文本。 |
| 9 `pages/forms`：checkbox/select | 布尔与选项可改 | 点击 switch；打开 picker，滚到 Banana 并确认模型为 b。 |
| 10 `pages/state`：v-show/v-if/v-for key、computed/watch/watchEffect、生命周期及 nextTick | 隐藏/销毁、按 key 换序、计算和副作用依次更新 | 更新并切换可见性，核对 BetaAlpha、挂卸载与 tick。 |
| 11 `pages/family`：withDefaults/defineProps、defineEmits | 未传 prop 有默认值；监听方直接收 payload | 点 Emit，观察父级 heard。 |
| 12 `pages/family`：默认、具名、动态作用域 slot | 内容显示，动态插槽收到 label | 观察三类插槽及降级诊断。 |
| 13 `pages/family`：provide/inject ref + computed | 模板/计算值随注入更新 | 点 Change injection，检查 red → blue。 |
| 14 `pages/family`：模板 ref、defineExpose | 父组件读取暴露方法 | 点 Read exposed child，核查状态和诊断。 |
| 15 `pages/platform`：div/span/button/a/img | 对应界面、链接和本地 SVG 可用 | 验证图片出现、Home link 导航。 |
| 16 `pages/platform`：Teleport、Transition | 内容传送、离场动画 | 点 Toggle，检查 DOM 替代效果及降级信息。 |
| 17 `pages/router`：useRouter/push；app RouterView | 浏览器路由切页并渲染视图 | 点 Router push，核对栈、RouterView 诊断；其它导航形式独立探测。 |
| 18 `pages/async`：异步页面初始化 | 用异步 `onLoad` 更新已声明的 ref，显示 `awaited` | 顶层 await 的源码行诊断见 `tests/e2e/phase16-setup.test.ts`。 |
| 19 `pages/browser`：localStorage/fetch | 存取成功、得到 Response | 点 Storage/Fetch，记录错误及替代 API 提示。 |
