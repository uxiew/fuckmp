# 软件工程全量整改与架构演进计划

更新日期：2026-12-29

本文档用于固化 `fuckmp` 编译器与 `fuckmp-ui` 组件库的软件工程整改基准与后续演进顺序。所有改动严格遵循两个核心前提：

1. **Native-first + Thin Runtime 边界不可退化**：模板、样式、事件和组件优先静态编译为微信原生产物（WXML / WXSS / JS / JSON），`runtime-injection.js` 仅允许包含 `core` 与 `reactivity`，绝不引入伪运行时兼容层或 VDOM 模拟。
2. **现代纯 ESM 工具链契约**：编译器主包、配置加载器与脚手架全面采用纯 ESM（`"type": "module"`、显式 `"exports"`、原生 TypeScript 配置解析），Node 侧源码严禁回退使用 CommonJS `require()`、`module.exports`、`__dirname` 或 `__filename`（目标产物面向微信小程序原生运行时的 `require('./runtime-injection.js')` 与 WXS `module.exports` 属于微信宿主平台规范，不受此限）。

## 总体阶段矩阵

| 阶段 | 核心目标 | 状态 | 关键验收指标与实测口径 |
| :--- | :--- | :--- | :--- |
| **R1** | 工程基线、纯 ESM 发布契约、工具链止血与原生 TS 配置打通 | 已完成 | `eslint src` 在当前规则集下 0 错误 0 警告；全量测试耗时 451s → 118s 且 0 失败；tarball 解包体积 7.55 MB → 3.95 MB |
| **R2** | 主编译链路与 CLI 传递依赖图彻底解耦遗留模块、样式重复遍历消除、废弃 API 契约与依赖图门禁固化 | 已完成 | `esbuild` `metafile` 校验 CLI 与 `compiler.ts` 传递依赖图遗留模块数 `16 → 0`（削减约 85 KB 遗留源码 / ~72 KB 打包体积）；Sass 弃用警告 0 条 |
| **R3** | 微信基础库 3.x / `glass-easel` / Skyline 样式合规化与 UI 视觉还原 | 已完成 | 微信开发者工具（基础库 `3.8.12`）WebView + Skyline 双引擎实测通过：`<style scoped>` 收敛至 `.fmp-scope-*`（`data-v-` 残留 0 处）；保留合法 `@media` / `box-shadow` / `text-shadow` / 单函数 `filter` / `@keyframes` 与原生 `vh`/`vw`；`ui-showcase` 经 `wcc` / `wcsc` 与双引擎运行 0 报错 |
| **R4** | 开发期架构收敛：物理删除 41 个遗留文件、合并单一冻结配置源、冻结内置虚拟 UI（保持 dogfood 版本号不变） | 已完成 | 已物理移除 41 个遗留源码文件（7,717 行）及 23 个专属旧测试（`dist/index.d.ts` `104.99 KB → 81.29 KB`）；落地 `resolveProjectConfig()` 单一深度冻结配置快照；冻结内置 `fuckmp/ui` 23 个基础原语；项目保持 dogfood 开发期版本号（`fuckmp@1.0.0`、`fuckmp-ui@0.1.0`） |
| **R5** | 现代纯 ESM 工具链、全工作区 Lint 收紧、孤立模块清零与发布类型契约门禁 | 已完成 | 升级 ESLint `10.17.0` + `typescript-eslint@8.77.0`（扩展至 `src` + `packages/ui` + `scripts` + `tests` + 根配置，非测试代码开启 `no-explicit-any: error`）、Vitest `5.1.2` + Vite `8.4.6`、`chokidar@6.0.1`、`commander@15.1.0`、`@vue/*@3.5.48`、`@babel/*@^7.29.0`、`tsup@8.5.1`、`esbuild@0.28.2`、`typescript@5.9.3` + `vue-tsc@3.4.5`；清理孤立模块 `src/optimization/*`（5 文件）与失效脚本 `scripts/run-tests.ts` 并固化 `src` 运行时模块 100% 可达门禁；CI 与 `prepublishOnly` 接入 `publint --strict` + `attw --pack . --profile esm-only` |
| **R6** | 可选低优维护项：平铺源码目录按编译阶段子目录分层 | 低优可选 | 仅在 R4 删减死代码与配置合并稳定后按需推进，不与功能或架构删减捆绑 |

## R1：工程基线、纯 ESM 发布契约与工具链止血（已完成）

### 已落地项与验证口径说明
- **开源合规与包导出契约**：补齐根目录 `LICENSE`（MIT）与 `.github/workflows/ci.yml`（Node 24 LTS + pnpm 10）；在根 `package.json` 与 `packages/ui/package.json`（含 `packages/ui/scripts/generate.mjs`）补齐显式 `"exports"`（`.`、`./wxs`、`./wxs.d.ts`、`./package.json`）、`"sideEffects": false` 与 `"engines": { "node": ">=22.0.0" }`。
- **构建产物去重与防污染**：`tsup.config.ts` 启用 `splitting: true` 与 `target: 'node22'`，`build` 前强制清理 `dist/`，消除 CLI 与库入口重复打包及 `dist/fuckmp-inject-dump-*` 残留目录；`scripts/package-smoke.ts` 增加 `LICENSE` 与 `dist/` 嵌套目录强校验。
- **纯 ESM 运行期崩溃暗雷清除**：移除 `src/utils/path-resolver.ts` 中的 `require('fs')` 并支持带注释/尾逗号的 JSONC `tsconfig.json` 解析；修复 `src/compiler/runtime-integration.ts` 的 `__dirname` 崩溃与 `src/optimization/performance.ts` Worker 线程的 `require('worker_threads')` / 未定义 `compileFile` 缺陷；将 `MiniProgramOptionsGenerator.generateDataFunction` 改为确定性 `ExecutableOptionValue`，消除对打包器 `Function.prototype.toString()` 缩进的隐式耦合。
- **Lint 口径说明与监听/并发测试加固**：
  - 修复 `eslint.config.js` 与 `lint` 脚本，加入 `no-restricted-globals` 强制拦截 `src/**/*.ts` 中的 `__dirname`、`__filename`、`require`。**当前 Lint 口径说明**：`0 错误 0 警告` 的检查范围为 `src/**/*.ts`，其中 `@typescript-eslint/no-explicit-any`、`ban-types`、`no-non-null-assertion` 等历史宽松规则当前处于关闭状态，`tests/` 与 `packages/ui/` 尚未纳入根 ESLint（避免一次性大面积改动存量 AST 代码，后续在 R5 随 ESLint 升级分阶段收紧）。
  - `chokidar` 显式设置 `useFsEvents: false` 规避 macOS `fsevents` 静默丢事件，修复 `syncSetupModules` 版本号同步时序；测试临时目录按 Worker 进程隔离并开启 `fileParallelism: true`。
- **配置、Sass、脚手架与基础库默认值**：公开导出 `defineConfig`，通过 `esbuild.transformSync` 原生支持 `fuckmp.config.ts` / `vue3mp.config.ts` 同步加载；修复 `ConfigManager.isDevelopment()` 误用 `!minify` 的判定缺陷；`StyleParser` 支持 `<style lang="sass">` 缩进语法、`@use` `_partial` 解析及安全 `$` 文本替换；修复 `create` 纯 JS 模板输出非法 TS 泛型语法；`project.config.json` 默认 `libVersion` 升级至 `3.8.12` 并支持深度合并 `setting` / `packOptions` / `condition`；修正 `README.md`（完整列出 18 个 `fuckmp-ui` 组件）与 `docs/config-guide.md`。

## R2：主编译链路与 CLI 传递依赖图彻底解耦遗留模块（已完成）

### 根因诊断
1. **三处耦合点导致 CLI 与主编译器仍拖带 16 个遗留模块**：除 `src/compiler/compiler.ts` 直接导入并实例化从未调用的 `createDefaultPluginManager()` 外，还存在两处隐式传递依赖：一是 `src/compiler/runtime-injector.ts` 仅为读取默认基础配置对象导入了 `RuntimeIntegration`（`src/compiler/runtime-integration.ts`）；二是 `src/transformer/index.ts` 桶文件 `export * from './enhanced-script-transformer.js'`，导致任何导入 `@/transformer` 的主链路模块都会把 `EnhancedScriptTransformer` 与 `@/plugins/registry`（共 **16 个遗留模块、85,436 字节源码、约 72 KB 打包代码**）拖入 CLI 与主编译器包体。若不全部切断，R4 删除遗留目录时主编译链路会直接编译断裂。
2. **样式重复单位遍历与作用域哈希不一致**：`StyleParser.processPostCSS` 在 `v-bind()` 降级前已经跑了一遍 `createStyleUnitPlugin(pxToRpx)`，`StyleTransformer.transformMiniprogramStyles` 在 `lowerSfcCssBindings` 后又跑了一遍 `transformStyleUnits`；同时 `shared-generator-utils.ts` 后备 `generateScopeId` 截取 8 位哈希，而 `style-transformer-utils.ts` 的 `generateStyleScopeId` 截取 6 位哈希。
3. **Dart Sass 3.0 弃用函数残留**：TouchWX 两个迁移示例中的 `ui-segment-item.vue` 仍使用全局 `lighten()` 函数，每次跑测试触发两条 Dart Sass 弃用告警。

### 已落地项
- **彻底切断三处遗留依赖链**：移除 `src/compiler/compiler.ts` 对 `@/plugins` 的导入与 `pluginManager` 字段；在 `src/compiler/runtime-injector-utils.ts` 内联自包含的 `RuntimeBaseConfig` 与 `createDefaultRuntimeBaseConfig()`，彻底移除 `src/compiler/runtime-injector.ts` 对 `RuntimeIntegration` 的引用（`runtime-integration.ts` 改为复用 `RuntimeBaseConfig` 类型并标注 `@deprecated`）；同时从 `src/transformer/index.ts` 桶文件中移除 `enhanced-script-transformer.js` 重导出，仅在根库入口 `src/index.ts` 为兼容 `1.x` 外部 API 保留带 `@deprecated` 标注的直接重导出，使 CLI 入口与主编译器实现真正的 **0 遗留模块依赖**。
- **完整传递依赖图自动化门禁（`tests/quality/architecture-boundaries.test.ts`）**：直接调用 `esbuild.build(..., { metafile: true })` 解析 `src/cli/index.ts` 与 `src/compiler/compiler.ts` 的**完整传递依赖图**，断言 `src/plugins/**`、`src/runtime/**`、`runtime-integration*.ts` 与 `enhanced-script-transformer.ts` 的命中数为 `0`；同时校验 `StyleParser` 不重复挂载 `createStyleUnitPlugin` 以及 WXML/WXSS `scopeId` 哈希输出一致。
- **消除重复遍历与 Sass 告警**：移除 `StyleParser.processPostCSS` 中重复的 `createStyleUnitPlugin`；将 `generateScopeId` 统一为 6 位哈希；将两套 TouchWX 示例中的 `lighten()` 替换为 `@use 'sass:color'` + `color.adjust()`。

## R3：微信基础库 3.x / `glass-easel` / Skyline 样式合规化（已完成）

### 根因诊断与规范依据
- **属性选择器限制**：微信自定义组件 WXSS 与 [Skyline WXSS 样式支持规范](https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/skyline/wxss.html?lang=en) 均明确不支持属性选择器 `[attr]` 与通配符 `*`。当前 `<style scoped>` 默认输出 `.cls[data-v-xxxxxx]` 与 `<view data-v-xxxxxx>`，在 Skyline 模式下不生效；而 `:deep()` 路径已验证 `.fmp-scope-xxxxxx` 类选择器方案可行。
- **`@media` 媒体查询被一刀切误删**：`src/transformer/style-transformer-cleanup-utils.ts` 当前用正则直接删除所有 `@media` 规则，但微信官方 [DarkMode 深色模式适配指南](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/darkmode.html?lang=en) 明确支持在 WXSS 中使用 `@media (prefers-color-scheme: dark)` 适配主题，WebView WXSS 亦支持常规媒体查询。
- **视觉属性与关键帧动画剥离**：`style-transformer-cleanup-utils.ts` 目前无条件剥离 `box-shadow`、`text-shadow`、`filter` 及非 CSS Modules 的 `@keyframes`。微信 WebView 与 [Skyline WXSS 文档](https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/skyline/wxss.html?lang=en) 均已列出 `box-shadow`、`filter`（注：Skyline 当前不支持多函数组合 `filter`）及关键帧动画支持；剥离逻辑导致 `fuckmp-ui` 中 `Input` 聚焦光环、`Switch` 阴影丢失，`Spin` 与 `Button` 旋转加载动画静止。
- **视口单位硬编码强转**：`transformStyleUnits` 将 `vh` / `vw` 按固定 `667px` / `375px` 屏幕写死换算为 `rpx`，破坏不同宽高比设备的真实视口比例。

### 双引擎实测结论与已落地项
1. **前置 WebView + Skyline 双渲染引擎实测（微信开发者工具 `2.02.2612010` / 基础库 `3.8.12`）**：
   - 属性选择器 `.attr-target[data-v-a1b2c3]`（声明 `120px × 36px`）在 WebView 命中，但在 Skyline（`renderer: "skyline"` + `glass-easel`）下完全失配并回退为块级全宽 `390 × 19`；切换为 `.class-target.fmp-scope-a1b2c3` 后在双引擎均精确命中且 `@keyframes` 旋转动画实时生效。
   - `@media (prefers-color-scheme: dark)` 在切换深色模式后于 WebView 与 Skyline 双端同步生效；`box-shadow`、`text-shadow`、单函数 `filter` 与原生 `50vw` / `20vh` 在双引擎均按真实视口比例渲染（Skyline 对多函数组合 `filter` 存在平台限制）。
2. **统一 `.fmp-scope-<6位哈希>` 类选择器隔离与属性边界保护**：将 `addScopedStyles` 与 `addScopeAttributes` 全面收敛到 `.fmp-scope-<id>` 类注入（兼容静态 `class="foo"` 与动态 `class="{{expr}}"`，不产生重复 `class` 属性），使用 `(?<![\w-])class=` 负向后行断言防止误匹配 `hover-class`、`placeholder-class` 等连字符属性，全量编译产物 `data-v-*` 残留清零。
3. **精细化 WXSS 规则保留、单次 AST 遍历与编译期诊断**：合并 `transformStyleProperties` 与 `removeUnsupportedStyleRules` 为单次 PostCSS AST 遍历；保留 `@media`（递归为内部选择器注入作用域类并拦截 `*` 通配符）、`@keyframes` / `@-webkit-keyframes`、`box-shadow`、`text-shadow` 与单函数 `filter`（对多函数组合 `filter` 输出含文件名与精确行号的编译警告），原生透传 `vh` / `vw`。
4. **UI 视觉还原、快照同步与监听并发稳定性加固**：补齐 `packages/ui` 中 `Button`、`Spin`、`Switch` 的 `@keyframes` 旋转加载动画并恢复 `Input`、`Switch` 的 `box-shadow`，同步更新受影响的 17 个组件 `output.snap`（无状态内联组件 `Space` 保持 `.fmp-sfc-*` 不变）、`scripts/package-smoke.ts` 与架构边界门禁；修复 `compiler-watch-utils.ts` 中 `watcher.close()` 的在途编译任务排空竞态并收敛 Vitest 线程池上限（`maxThreads: 4`）。`examples/ui-showcase` 经官方 `wcc`（42 文件）、`wcsc`（40 文件）编译及模拟器 WebView + Skyline 双引擎加载验证均为 0 报错（模拟器双引擎已实测通过；物理手机真机待连线后做发版前抽检）。

## R4：开发期架构收敛（已完成）

### 已落地项与验证结果
> **版本策略说明**：当前项目整体仍处于 dogfood 开发期，本次重构仅清理未接入主链路的内部死代码与重复配置加载器，**不拉升大版本号**，保持 `fuckmp@1.0.0` 与 `fuckmp-ui@0.1.0`。

1. **物理删除未接入主链路的 41 个遗留源码文件与 23 个专属旧测试**：
   - 已物理删除 `src/plugins/`（**17 个文件**）、`src/runtime/`（**21 个文件**）及 3 个桥接文件（`src/compiler/runtime-integration.ts`、`src/compiler/runtime-integration-utils.ts`、`src/transformer/enhanced-script-transformer.ts`），合计 **41 个源码文件、7,717 行**，同步删除对应的 **23 个旧单测/集成测试文件**，并从 `src/index.ts` 与 `tsconfig.json` 移除全部遗留符号导出和 `@/runtime/*` 路径别名。
   - 构建产物类型声明 `dist/index.d.ts` 由 `104.99 KB` 进一步降至 **`81.29 KB`**（较初始 `120.55 KB` 累计缩减 `39.26 KB`），根库入口 `dist/index.js` 降至 `3.72 KB`。
2. **落地单一深度冻结配置源 `resolveProjectConfig()`（`src/config/project-config.ts`）**：
   - 统一收敛配置文件发现（`discoverProjectConfigPath`）、同步 TS/JS/JSON 加载（`loadProjectConfigFile`）与深度冻结快照构造（`resolveProjectConfig` + `deepFreeze`），消除原本分散在 `ConfigManager.fromFile` 与 `UserConfigManager.loadConfigFile` 的两套重复 `esbuild` + `node:vm` 加载器。
   - 补齐 `UserConfig` 对顶层编译参数（`input`、`output`、`appId`、`mode`、`features`、`optimization`、`injection`）的类型声明，使单文件 `defineConfig({...})` 同时具备编译选项与小程序配置的完整类型推导；`Vue3MiniprogramCompiler` 与 `ConfigGenerator` 全面切换至单一只读 `ResolvedProjectConfig` 快照，消除编译启动阶段的重复磁盘读取（`ConfigManager` 与 `UserConfigManager` 精简为委托至同一加载器的 `@deprecated` 兼容薄层）。
3. **冻结内置虚拟 UI（`fuckmp/ui`）并固化架构守卫门禁**：
   - 在 `src/transformer/ui/registry.ts` 导出 `Object.freeze` 锁定的 `FROZEN_BUILTIN_UI_COMPONENT_NAMES`（固定为既有 23 个基础组件），同步更新 `AGENTS.md` 与 `docs/ui-component-contract.md`，明确所有新组件与新需求统一在独立 SFC 包 `packages/ui`（`fuckmp-ui`）中演进。
   - 在 `tests/quality/architecture-boundaries.test.ts` 增加对已删除遗留目录/文件物理不存在、`src/index.ts` + `src/cli/index.ts` + `src/compiler/compiler.ts` 全入口传递依赖图零遗留耦合、`resolveProjectConfig()` 深度冻结及内置 UI 冻结清单的自动化断言；全量回归测试（根包 **145/146 文件、974 通过、5 跳过、0 失败**，`packages/ui` **21/21 通过**）全部绿灯。

## R5：现代纯 ESM 工具链与发布校验门禁升级（已完成）

### 已落地项、版本选型依据与不兼容行为适配
1. **Node 引擎契约与打包器 / 编译工具链选型（零 peer / engine 告警）**：
   - 根包与 `packages/ui` 统一声明 `"engines": { "node": ">=22.12.0" }`（对齐运行时依赖 `commander@15.1.0`、测试框架 `vitest@5.1.2` 与 `vite@8.4.6` 的最低 Node 要求），同时保持 `"peerDependencies": { "vue": "^3.5.35" }`，兼容消费端 `vue@3.5.35 ~ 3.5.48` 无冲突安装。
   - **打包器保持 `tsup@^8.5.1` + `esbuild@^0.28.2`**：实测 npm 注册表中 `tsup@9.0.0`、`tsdown@0.23.13` 与 `@babel/*@8.1.8` 均强制声明 `engines.node: "^22.18.0 || ^24.11.0 || >=26.0.0"`，会将 Node `24.0 ~ 24.10`（含当前开发运行时 `24.9.0`）及 `22.12 ~ 22.17` 排除在外；因此打包器升级至 `tsup@8.5.1`，Babel 统一锁定在 `^7.29.0`（解析安装 `7.29.20` / `7.29.21`，避免误装 `8.x`）。
   - **TypeScript 与 Sass 兼容边界**：`typescript` 升级至 `^5.9.3`、`vue-tsc` 升级至 `^3.4.5`（完全满足 `typescript-eslint@8.77.0` 的 `>=4.8.4 <6.1.0` peer 范围，规避 TS `6.x` / `7.x` 破坏性漂移）；`sass` 升级至 `1.x` 最新稳定版 `^1.109.0`（匹配 `vite@8.4.6` 的 `peerDependencies.sass: "^1.70.0"`，避免跨入 Dart Sass 2.0 破坏性变更），`@vue/compiler-sfc` 与 `@vue/reactivity` 拉齐至 `^3.5.48`。
2. **五大核心上游破坏性变更适配**：
   - **`@babel/traverse@7.29.20` ESM 实时绑定常量性修正**：Babel `7.29` 将 ES Module 导入绑定（`binding.kind === 'module'`）的 `binding.constant` 修正为 `false`；已在 `src/parser/script-injection-key.ts` 精确放行无本地违规（`constantViolations.length === 0`）的模块导入绑定，并继续由被导入模块的 AST 常量性校验兜底，恢复跨文件 `Symbol` 注入键静态解析（已全量排查 `src/` 内全部 54 处 `constant` 引用，确认其余调用点均限定于本地 `VariableDeclarator` / `FunctionDeclaration`）。
   - **`chokidar@6.0.1` 纯 ESM 与移除 glob 监听适配**：移除 `src/compiler/compiler-watch-utils.ts` 与 `src/cli/commands/build-wxs-types.ts` 中已废弃的 `useFsEvents` 选项及 glob 模式，切换为目录根监听 + 基于 `fs.Stats` 的 `ignored` 过滤谓词与 `unknown` 错误类型收窄。
   - **`eslint@10.17.0` + `@eslint/js@10.0.1` + `typescript-eslint@8.77.0` 全工作区覆盖与规则收紧**：移除旧拆分包 `@typescript-eslint/eslint-plugin`、`@typescript-eslint/parser` 与未使用的 `eslint-plugin-prettier`；将 `pnpm lint` / `pnpm lint:check` 从仅检查 `src` 扩展至全工作区（`src`、`packages/ui`、`scripts`、`tests`、`tsup.config.ts`、`vitest.config.ts`、`eslint.config.js`），全仓统一拦截 CommonJS `__dirname` / `__filename` / `require`，在全部非测试源码中开启 `@typescript-eslint/no-explicit-any: 'error'` 与 `@typescript-eslint/no-unused-vars: 'error'`，并将遗留写入仓库内 `tests/temp` 的 5 个测试全部收敛至 `os.tmpdir()` 独立临时目录。
   - **`commander@15.1.0` 严格参数校验**：适配 Commander 15 默认 `allowExcessArguments(false)` 行为，规范化 5 个 CLI 子命令单测的父命令挂载方式。
   - **`vitest@5.1.2` + `vite@8.4.6` 进程池隔离与构造器 Mock 规范**：将 `vitest.config.ts` 与 `packages/ui/vitest.config.mjs` 中已移除的 `poolOptions` 迁移至顶层 `pool: 'forks'` 与 `maxWorkers: 4`（隔离多 Worker 并发下的 `chokidar` 监听与 `libuv` 线程池竞争，并对齐 CLI 子进程超时预算），同步清理残留 `@/runtime` 别名并补齐 `@/config`；将单测中用作 `new` 构造器的箭头函数 Mock 改为标准 `function` 声明。
3. **发布契约自动化门禁（`publint` + `attw`）**：
   - 新增根脚本 `"check:exports": "publint --strict && publint packages/ui --strict && attw --pack . --profile esm-only"`，并接入 `prepublishOnly` 与 `.github/workflows/ci.yml`。
   - 实测 `fuckmp` 与 `fuckmp-ui` 均通过 `publint --strict`（0 告警），`attw --pack . --profile esm-only` 对全部 4 个公开子路径（`fuckmp`、`fuckmp/wxs`、`fuckmp/wxs.d.ts`、`fuckmp/package.json`）在 `node16 (from ESM)` 与 `bundler` 解析模式下全部绿灯。
4. **孤立模块清零、全模块可达性与文档隐私/基线一致性门禁**：
   - 物理移除最后 5 个零引用的孤立源码文件 `src/optimization/*`（及对应 3 个单测）与已失效脚本 `scripts/run-tests.ts`，将 `scripts/**/*`、`tsup.config.ts` 与 `vitest.config.ts` 一并纳入根 `tsconfig.json` 严格类型检查（`noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`），并在 `tests/quality/architecture-boundaries.test.ts` 增加 **`src/` 全量非纯类型源码文件 100% 可由公开入口（`src/index.ts` + `src/cli/index.ts`）传递到达** 的强断言，从根源杜绝孤立死代码与脚本腐化。
   - 清理文档与迁移脚本中的本机开发目录硬编码与时区后缀，同步更新 `README.md`、`docs/latest-platform-baseline.md`、`docs/native-first-runtime-boundary.md`、`docs/migration-guide.md`、`docs/vue3_to_miniprogram_guide.md`、`docs/automation.md`、`docs/TODO.md` 的 Node `>=22.12.0`、`@vue/*@^3.5.48` 与 `.fmp-scope-*` 基线，并在 `architecture-boundaries.test.ts` 固化本机路径与时区后缀零泄漏门禁。

## R6：可选低优维护项——平铺目录分层

`src/compiler/`、`src/transformer/`、`src/parser/` 当前单层文件较多，但移动文件路径改动面大且无直接运行时收益。该项单独剥离为最低优先级可选维护项，仅在 R3–R5 全部稳定且无并行分支冲突时按需按子领域收敛，严禁与功能迭代或死代码清理混合提交。
