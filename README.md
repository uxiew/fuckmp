<p align="center">
  <img src="./docs/public/logo.svg" width="88" height="88" alt="FuckMP Logo" />
</p>

<h1 align="center">FuckMP</h1>

<p align="center">
  <strong>Zero-VDOM Vue 3.5+ 微信小程序编译器</strong><br/>
  编译期直出原生 WXML / WXSS / JS / JSON，支持 WebView 与 Skyline 双引擎。
</p>

<p align="center">
  <a href="https://uxiew.github.io/fuckmp/">文档站点</a> ·
  <a href="https://uxiew.github.io/fuckmp-ui/">FuckMP UI 组件库</a> ·
  <a href="./docs/features.md">特性矩阵</a> ·
  <a href="./docs/migration-guide.md">真实项目迁移</a>
</p>

---

## 核心特性

- **零虚拟 DOM（Native-first）**：无 DOM 模拟层，直接输出可审计的微信小程序原生文件。
- **Vue 3.5+ `<script setup>`**：支持 `defineProps` / `defineEmits` / `defineModel` / `useTemplateRef` / `useSlots` / `useId`、SCSS、WXS 与 `fmp-mode="inline"` 零实例内联。
- **双引擎就绪**：同时兼容 WebView 与 Skyline（`glass-easel`），内置 `wcc` / `wcsc` 与真实开发者工具自动化验收。
- **配套组件生态**：官方 [FuckMP UI](https://github.com/uxiew/fuckmp-ui) 提供 129 个 Naive UI 风格原生组件与 5 个编译期静态 Composable。

## 快速开始

环境要求：Node.js `>= 22.12.0`、pnpm `>= 10.0.0`。公开 CLI 入口为 `fuckmp` 与短别名 `fmp`。

```bash
pnpm add -D fuckmp
fuckmp create my-miniprogram
cd my-miniprogram && pnpm install
```

### 常用 CLI 命令

```bash
# 生产构建
fuckmp build --input src --output dist
fuckmp build --config vue3mp.config.js --minify
fuckmp build --config vue3mp.config.js --no-sourcemap
fmp build --input src --output dist

# 开发监听（fuckmp dev [options]）
fuckmp dev --config vue3mp.config.js
fuckmp dev --input src --output dist --sourcemap --no-minify
fuckmp dev --config vue3mp.config.js --minify --no-sourcemap
```

### 编程式 API

```ts
import { FuckMPCompiler } from 'fuckmp'

const compiler = new FuckMPCompiler({
  input: 'src',
  output: 'dist',
  appId: 'touristappid'
})

await compiler.compile()
```

## 文档索引

| 主题 | 文档 |
| :--- | :--- |
| 在线文档（GitHub Pages） | [https://uxiew.github.io/fuckmp/](https://uxiew.github.io/fuckmp/) |
| 特性与语法支持 | [docs/features.md](docs/features.md) |
| 配置指南 | [docs/config-guide.md](docs/config-guide.md) |
| WXS 视图层交互 | [docs/wxs-guide.md](docs/wxs-guide.md) |
| Native-first 运行时边界 | [docs/native-first-runtime-boundary.md](docs/native-first-runtime-boundary.md) |
| 真实项目迁移与常见构建失败排查（含诊断建议） | [docs/migration-guide.md](docs/migration-guide.md) |
| 模板与真实 DevTools 自动化验收 | [docs/automation.md](docs/automation.md) |

## License

[MIT](./LICENSE) © uxiew
