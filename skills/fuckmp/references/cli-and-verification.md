# CLI 配置与验收闭环（FuckMP）

## 目录

- [脚手架与构建命令](#脚手架与构建命令)
- [vue3mp.config.js 核心配置](#vue3mpconfigjs-核心配置)
- [静态产物编译门禁（wcc 与 wcsc）](#静态产物编译门禁wcc-与-wcsc)
- [微信开发者工具 wechatide 断言优先验收](#微信开发者工具-wechatide-断言优先验收)

## 脚手架与构建命令

```bash
# 1. 创建新项目（自动生成 Pure ESM 配置、TS 类型与 AGENTS.md）
npx fuckmp create my-mp-app --template basic

# 2. 开发监听模式
npx fuckmp build --config vue3mp.config.js --watch

# 3. 单次构建与生产压缩构建
npx fuckmp build --config vue3mp.config.js
npx fuckmp build --config vue3mp.config.js --minify --no-sourcemap

# 4. 产物包体与依赖分析
npx fuckmp analyze --config vue3mp.config.js
```

## vue3mp.config.js 核心配置

```js
import { defineConfig } from 'fuckmp'

export default defineConfig({
  input: 'src',
  output: 'dist',
  appId: 'your-miniprogram-appid',
  features: {
    scriptSetup: true,
    typescript: true,
    scss: true,
    compositionApi: true
  },
  optimization: {
    minify: false,
    sourcemap: true
  }
})
```

- 编译器会自动把 `src/` 下的页面、本地组件以及被引用的 `fuckmp-ui/*` 按需编译到 `dist/`（按源文件去重输出至 `dist/__fmp_packages/...`，`fmp-mode="inline"` 组件直接原地展开），无需在微信开发者工具中额外执行“构建 npm”。

## 静态产物编译门禁（wcc 与 wcsc）

在本机装有微信开发者工具的环境中，完成 `fuckmp build` 后可用内置底层编译器直接对 `dist/` 做语法与样式零容忍校验：

1. **`wcc -d`**：传入 `dist/` 下全部 `.wxml` 与 `.wxs` 文件，确保退出码为 `0` 且 `stderr` 为空（能立即捕获模板字面量泄漏、非法属性表达式或 WXS 语法错误）。
2. **`wcsc -db`**：传入 `dist/` 下全部 `.wxss` 文件，确保退出码为 `0` 且 `stderr` 为空。
3. 检查 `dist/` 下所有 `.wxss` 不残留无效的 Vue Web `[data-v-*]` 属性选择器。

## 微信开发者工具 wechatide 断言优先验收

静态编译通过不等于微信端渲染正确。实机/模拟器验收优先使用微信开发者工具 2.x 官方内置的 `wechatide` CLI（注意：不要将个人真实 AppID 写入代码仓库，仅在本地临时副本或环境变量中注入测试号）：

```bash
wechatide -c <clientName> open_project_window --project <dist或含project.config.json的绝对路径>
wechatide -c <clientName> simulator_open_page --project <项目绝对路径> --page pages/index/index
wechatide -c <clientName> automation_page_action --project <项目绝对路径> --action querySelectorAll --selector ".target"
wechatide -c <clientName> automation_page_action --project <项目绝对路径> --action getData
wechatide -c <clientName> get_simulator_console --project <项目绝对路径> --command "grep -i error"
```

- 先核验节点存在性、`getData` 状态变更、点击交互回写与控制台零报错；仅在必须核对视觉版式、间距、1px 边线或 Skyline 渲染差异时再调用 `simulator_screenshot`。
- 临时验收窗口用完后执行 `close_project_window` 与 `project_remove` 清理环境。
