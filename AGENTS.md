# AI 协作指南

## 项目目标

让开发者像写 Vue 3 项目一样写微信小程序：优先支持地道的 Composition API 与 `<script setup>`，由编译器抹平可映射的体验差异。产物是原生 WXML、WXSS、JS、JSON，从 `Page` / `Component` 运行；不引入 Vue 渲染器、VDOM 或 DOM 模拟。只保留响应式与 `setData` 所需的薄桥。不能原生等价实现时，给出源码文件、行号、降级行为和可用替代，不做无声失效。

**原生级运行时性能是项目的核心硬指标之一（媲美手写原生小程序）**：

- **零冗余跨线程 IPC（`setData`）**：挂载阶段将初始 `setup` / `computed` 状态合并为单次快照，同微任务拍内的多次响应式写入按最小路径自动折叠，引用/基础值未发生实质变更的赋值必须保持 **0 次** `setData` 调用（对照微信体验评分 `setData <= 20 次/秒` 与单次序列化 `<= 256 KB` 红线）。
- **O(1) 扁平路径快路径与最小分配**：`native-data-runtime.ts` 对最常见的顶层扁平键走零正则分配 O(1) 直写并保持 V8/JSCore 对象隐藏类稳定，嵌套路径采用有界缓存，`toNativeSetupData` 对基础类型惰性跳过 `WeakSet` 分配；能静态内联（`fmp-mode="inline"`）或下沉 WXS（`helpers.wxs` 纯 ES5 零正则）的视图逻辑绝不回退逻辑层 JS。
- **性能与体积门禁**：任何涉及 `src/compiler/codegen/` 或响应式桥接的改动，必须通过 `tests/e2e/performance-benchmark.test.ts` 真实编译产物吞吐基准、单文件源码 `<= 600` 行门禁（`tests/quality/source-size.test.ts`）以及 V8 四项覆盖率 `>= 80%`。

当前 `fuckmp` 与独立组件库 `fuckmp-ui`（`github:uxiew/fuckmp-ui`）均处于 `0.1.0-beta.x` 预发布迭代期（`publishConfig.tag = "beta"`），全仓强制 Pure ESM（`"type": "module"`，严禁新增 `.cjs`、`require()`、`__dirname`、`__filename`）。

## 改哪里

| 任务 | 主要入口 |
| --- | --- |
| 模板、表达式、事件、模型 | `src/parser/template-parser.ts`、`src/transformer/vue-template-*`、`src/transformer/wxml-*`；静态映射优先。 |
| setup、宏、作用域、脚本生成 | `src/parser/script-*`、`src/transformer/script-*`、`src/transformer/macro-handlers/`。 |
| 项目级配置、产物与薄运行时 | `src/config/project-config.ts`、`src/compiler/`、`src/compiler/codegen/`、`src/generator/`；薄运行时仅保留 `core` 与 `reactivity` 注入生成。 |
| UI | 独立 `fuckmp-ui` 与展示页 `examples/ui-showcase/` 位于独立仓库 `uxiew/fuckmp-ui`（本地同级 `../fuckmp-ui`，用 `pnpm test:linked-ui` 联动回归，见该仓 `AGENTS.md`）；编译器内置虚拟入口 `fuckmp/ui` 已冻结（不再新增组件），不混改。 |

共享 `TransformContext`（`src/types/compiler.ts`）只做增量扩展：新增字段应可选，不重命名、移除或改变既有字段契约；让不相关的调用方无需跟改。

## 必选技能与微信开发者工具联调

凡涉及编译产物在微信端的渲染、原生事件、样式隔离、WXS 或 WebView / Skyline（`glass-easel`）验证，**必须优先加载并遵循 `miniprogram-dev` 与微信开发者工具 2.x 官方内置 `wechatide-skill`（`wechatide -c <clientName>`，含 `initializer` / `compiler` / `automator` / `debugger` / `simulator`）**：

1. **首选官方 `wechatide` CLI（非沙箱环境执行）**：`check_wechatide_status` → `open_project_window` → `simulator_open_page` → `automation_page_action`（`querySelectorAll` / `getData` / `callMethod`）与 `automation_element_action` → `get_simulator_console --command "grep -i error"`；仅在版式、间距、颜色、1px 边线或 Skyline 渲染差异必须看画面时调用 `simulator_screenshot` 取证。在启用命令白名单的宿主（如 gld）中可按需放行 `wechatide`。
2. **静态与回归门禁**：显式用微信内置 `wcc -d`（传入全部 `.wxml` + `.wxs`）与 `wcsc -db`（全部 `.wxss`）校验退出码 0 且 `stderr` 为空；旧 `9420` 自动化端口（`miniprogram-automator`）仅用于 Vitest 回归脚本（`FUCKMP_REAL_DEVICE_TESTS=1` 或 `../fuckmp-ui` 的 `pnpm test:devtools`），其中 Skyline 断言统一走 `wechatide`。
3. **AppID 与产物卫生**：DevTools 2.x 自动化拒绝空 AppID 与 `touristappid`（报 `APPID_ERROR`），联调时通过 `get_user_appids --type miniprogram` 选用接口测试号并在临时副本或环境变量中注入；**严禁将个人 AppID、微信昵称、`openid` 或本机路径写入代码、文档或 commit**，临时窗口用完立即执行 `close_project_window` + `project_remove` 并清理目录。

## 交付与任务自审习惯

- **主动调研与并行子代理**：面对跨多模块排查、微信双引擎底层差异或外部框架规范对齐任务时，按需自动派发并行只读子代理并联网检索微信官方文档与上游源码，先拿确凿依据再落代码。
- **严格自我审查闭环**：交付前必须自审并跑通全套门禁（`pnpm build`、`pnpm type-check`、`pnpm lint:check` 零告警、`pnpm check:exports`、`pnpm test:coverage` 四项 `>= 80%` 及涉及 UI 契约时的 `pnpm test:linked-ui`），核查边界条件、无 `any` 泄漏与零隐私路径残留。
- PR 描述、评审回复和验收报告使用中文（文档日期统一 `YYYY-MM-DD`，不附带时区后缀）。将同一批改动集中提交、减少推送，节约 GitHub Actions 配额；未授权不推送。
- 先写最小 Vue SFC 复现和回归；优先检查最终产物。运行 `pnpm test:run`，涉及生成或 UI 时再按[自动化索引](docs/automation.md)跑对应产物检查。
- 不凭 `wcc` 或 `wcsc` 退出码判断通过。区分静态编译、DevTools 模拟器和真机；只拿原样产物验收，手改只能作单独的对照。
- [DevTools 验收流程](docs/acceptance/devtools-acceptance.md) · [微信原生行为与复现](docs/acceptance/wechat-native-gotchas.md) · [文档索引](docs/README.md)。
