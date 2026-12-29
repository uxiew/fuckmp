# 自动化测试与验收

## 测试体系

FuckMP 使用 Vitest 作为测试框架，测试覆盖编译器核心、端到端验收和质量检查三个层级。

### 运行测试

```bash
# 全量非交互测试（主包 + packages/ui）
pnpm test:run

# 质量与发布契约门禁（类型检查 / 全仓 ESLint / UI 生成物 / publint + attw）
pnpm type-check
pnpm lint:check
pnpm check:ui-generated
pnpm check:exports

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

独立组件包 `fuckmp-ui` 的原生编译产物快照测试位于 `packages/ui/tests/`，由 `pnpm test:run` 一并执行。

### 编译回归测试索引

- TS + SCSS 基础模板：[脚手架编译测试](../tests/cli/create-templates.test.ts)。
- 宏与模型：[类型 props](../tests/e2e/define-props-type-based.test.ts)、[类型 emits](../tests/e2e/typed-emits.test.ts)、[原生 v-model](../tests/e2e/native-v-model.test.ts)、[默认值](../tests/e2e/with-defaults-props.test.ts)、[props 解构](../tests/e2e/reactive-props-destructure.test.ts)。
- 原生映射：[插槽与依赖注入](../tests/e2e/slots-provide-inject-boundary.test.ts)、[组合式 API](../tests/e2e/composition-api-native.test.ts)、[useId](../tests/e2e/use-id-native.test.ts)。
- 降级边界：[模板](../tests/e2e/unsupported-template-boundary.test.ts)、[watcher](../tests/e2e/watcher-degrade.test.ts)、[defineExpose](../tests/e2e/define-expose-degrade.test.ts)、[defineOptions](../tests/e2e/define-options-degrade.test.ts)、[defineSlots](../tests/e2e/define-slots-degrade.test.ts)、[模板 ref 原生映射与降级](../tests/e2e/use-template-ref-native.test.ts)。
- 可选冒烟：[DevTools](#自动化冒烟测试)（执行 `tsx scripts/real-miniprogram-devtools-smoke.ts`）和 [npm 打包安装](#npm-包发布验收)，两者默认跳过。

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

### MCP 集成

可通过 wechat-devtools-mcp 接入微信开发者工具：

```json
{
  "mcpServers": {
    "wechat-devtools": {
      "command": "npx",
      "args": [
        "-y",
        "wechat-devtools-mcp",
        "--projectPath=./test-output/real-miniprogram",
        "--cliPath=/Applications/wechatwebdevtools.app/Contents/MacOS/cli"
      ]
    }
  }
}
```

## npm 包发布验收

```bash
FUCKMP_PACKAGE_SMOKE=1 pnpm test:package-smoke
```

执行流程：`pnpm build` → `npm pack` → 临时项目安装 tarball → 验证根入口和两个 CLI bin → 用安装后的 `fuckmp build` 编译社区自提示例并检查原生路由、组件引用和 JS/WXML/WXSS。

## 参考链接

- [微信小程序自动化文档](https://developers.weixin.qq.com/miniprogram/dev/devtools/auto/quick-start.html)
- [wechat-devtools-mcp](https://github.com/jiawei686/wechat-dev-mcp)
- [weapp-dev-mcp](https://github.com/yfmeii/weapp-dev-mcp)
