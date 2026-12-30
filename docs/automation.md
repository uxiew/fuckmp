# 自动化测试与验收

## 测试体系

FuckMP 使用 Vitest 作为测试框架，测试覆盖编译器核心、端到端验收和质量检查三个层级。

### 运行测试

```bash
# 全量非交互测试
pnpm test:run

# 质量与发布契约门禁（类型检查 / 全仓 ESLint / publint + attw）
pnpm type-check
pnpm lint:check
pnpm check:exports

# 同级双仓协同回归（自动检测 ../fuckmp-ui 并运行 UI 全套门禁）
pnpm test:linked-ui

# 交互式监听模式
pnpm test

# 指定目录
pnpm vitest run tests/e2e

# 监听模式
pnpm test:watch

# 覆盖率
pnpm test:coverage
```

### 测试目录结构

```
tests/
├── cli/               # CLI 子命令、监听恢复与原生 DX 集成测试
├── compiler/          # 编译器核心模块单元测试
├── config/            # 单一冻结配置源与多格式配置加载测试
├── e2e/               # 端到端编译验收测试
├── generator/         # 代码生成器测试
├── parser/            # SFC / 脚本 / 模板 / 样式解析测试
├── quality/           # 架构边界、单文件规模与文档/包契约门禁测试
├── scripts/           # 自动化冒烟脚本测试
└── transformer/       # 模板/脚本转换器测试
```

独立组件包 `fuckmp-ui`（`github:uxiew/fuckmp-ui`）的原生编译产物快照测试、原生 `Component()` 运行时交互及父子 `relations` 测试与展示页集成测试位于独立仓库 `fuckmp-ui` 中；当同级目录存在 `../fuckmp-ui` 时，可通过 `pnpm test:linked-ui` 一键联动执行。

### 编译回归测试索引

- TS + SCSS 基础模板：[脚手架编译测试](../tests/cli/create-templates.test.ts)。
- 宏与模型：[类型 props](../tests/e2e/define-props-type-based.test.ts)、[类型 emits](../tests/e2e/typed-emits.test.ts)、[原生 v-model](../tests/e2e/native-v-model.test.ts)、[默认值](../tests/e2e/with-defaults-props.test.ts)、[props 解构](../tests/e2e/reactive-props-destructure.test.ts)。
- 原生映射：[插槽与依赖注入](../tests/e2e/slots-provide-inject-boundary.test.ts)、[组合式 API](../tests/e2e/composition-api-native.test.ts)、[useId](../tests/e2e/use-id-native.test.ts)、[UI 与 llms.txt 反向驱动增强](../tests/e2e/ui-coevolution-llms.test.ts)、[进程内核心特性与模块解析](../tests/e2e/compiler-inprocess-features.test.ts)。
- 降级边界：[模板](../tests/e2e/unsupported-template-boundary.test.ts)、[watcher](../tests/e2e/watcher-degrade.test.ts)、[defineExpose](../tests/e2e/define-expose-degrade.test.ts)、[defineOptions](../tests/e2e/define-options-degrade.test.ts)、[defineSlots](../tests/e2e/define-slots-degrade.test.ts)、[模板 ref 原生映射与降级](../tests/e2e/use-template-ref-native.test.ts)。
- 编译器基建与监听：[监听与依赖恢复](../tests/compiler/compiler-watch-utils.test.ts)、[选项/缓存/路径与诊断工具](../tests/compiler/options-and-utils.test.ts)、[宏处理器与配置生成](../tests/transformer/macro-and-generator-coverage.test.ts)。
- 可选冒烟与真机自动化：[DevTools](#自动化冒烟测试)（执行 `tsx scripts/real-miniprogram-devtools-smoke.ts`）、[miniprogram-automator 真机交互](../tests/e2e/real-device.test.ts)（`FUCKMP_REAL_DEVICE_TESTS=1`，自动先编译 `examples/real-miniprogram`）和 [npm 打包安装](#npm-包发布验收)，默认均安全跳过。

### 真实示例验收

`examples/real-miniprogram` 是一个完整的 Vue3 小程序项目，覆盖了所有编译特性的验收：

```bash
# 编译验收测试（不启动 DevTools）
pnpm vitest run tests/e2e/real-example-acceptance.test.ts

# 手动编译查看产物
fuckmp build --input examples/real-miniprogram --output test-output/real-miniprogram --app-id touristappid
```

`examples/community-pickup` 补充了从商品列表、组件预订事件到页面更新和自提须知的业务链。两个项目的原生产物验收及已知不通过用例见 [Phase 1 P 验收记录](phase-1-p-acceptance.md)。

## 微信开发者工具集成

日常联调与 UI/交互核验**优先使用微信开发者工具 2.x 自带的官方 `wechatide` CLI / Skills**（配合 `wechatide-skill` 与 `miniprogram-dev` 技能），无需额外安装第三方社区 MCP 包：

```bash
wechatide -c <clientName> check_wechatide_status
wechatide -c <clientName> open_project_window --project <编译产物绝对路径>
wechatide -c <clientName> simulator_open_page --project <编译产物绝对路径> --page pages/index/index
wechatide -c <clientName> automation_page_action --project <编译产物绝对路径> --action getData
wechatide -c <clientName> get_simulator_console --project <编译产物绝对路径> --command "grep -i error"
```

注意：微信开发者工具 2.x 自动化不支持空 AppID 或 `touristappid`，联调时需在临时副本或环境变量中使用接口测试号 AppID（切勿将真实 AppID 提交入库）。同级 `../fuckmp-ui` 仓库同时提供 `FUCKMP_UI_DEVTOOLS_E2E=1 FUCKMP_UI_DEVTOOLS_APPID=<测试号> pnpm test:devtools` 一键完成 `wcc`/`wcsc`、WebView 全量 131 路由与搜索／分类／进退栈交互及 Skyline（`glass-easel`）双引擎端到端验证。

自动化冒烟只检查打开流程；逐项 UI、交互与原样产物复验见[微信开发者工具验收](acceptance/devtools-acceptance.md)。

### 自动化冒烟测试

默认安全跳过 GUI 调用，可安全纳入本地检查：

```bash
pnpm test:real-devtools
```

显式 opt-in 启动微信开发者工具：

```bash
FUCKMP_REAL_DEVTOOLS_SMOKE=1 \
WECHAT_IDE_CLI=/Applications/wechatwebdevtools.app/Contents/MacOS/cli \
pnpm test:real-devtools
```

### 环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `FUCKMP_REAL_DEVTOOLS_SMOKE` | 启用真实 DevTools 调用 | 未设置（跳过） |
| `WECHAT_IDE_CLI` | 微信开发者工具 CLI 路径 | — |
| `FUCKMP_REAL_MINIPROGRAM_APPID` | 覆盖测试 AppID | `touristappid` |
| `FUCKMP_REAL_MINIPROGRAM_OUTPUT` | 覆盖输出目录 | `test-output/real-miniprogram` |
| `WECHAT_DEVTOOLS_AUTO_PORT` | 自动化端口 | `9420` |

### 官方 MCP 接入（可选）

当宿主未直接调用 `wechatide` CLI Skills、需要通过 MCP 协议接入时，在微信开发者工具「设置 → 安全」中开启并直接复制官方内置的 `wechatide mcp` 配置（使用独立 MCP Token，勿安装同名第三方社区包）。

## npm 包发布验收

```bash
FUCKMP_PACKAGE_SMOKE=1 pnpm test:package-smoke
```

执行流程：`pnpm build` → `npm pack` → 临时项目安装 tarball → 验证根入口和两个 CLI bin → 用安装后的 `fuckmp build` 编译社区自提示例并检查原生路由、组件引用和 JS/WXML/WXSS。

## 参考链接

- [微信小程序自动化文档](https://developers.weixin.qq.com/miniprogram/dev/devtools/auto/quick-start.html)
- [wechat-devtools-mcp](https://github.com/jiawei686/wechat-dev-mcp)
- [weapp-dev-mcp](https://github.com/yfmeii/weapp-dev-mcp)
