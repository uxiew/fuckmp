# UI 组件开发指南

## 包边界

`packages/ui` 是可独立发布的 `fuckmp-ui` 源码包；当前和编译器共用 pnpm workspace 以便快速迭代。它的测试只使用编译器公开入口，组件本身不访问编译器内部目录。编译器通过通用包解析处理这些 SFC，不内置库路径或组件名。页面和组件只从 `fuckmp-ui/组件名` 导入，不直接引用包内文件。

每个 `packages/ui/src/<name>/` 目录包含：

- `Comp.vue`：组件入口，使用 Vue 3 `<script setup lang="ts">`。
- `types.ts`：props 和公开类型，通过 `fuckmp-ui/<name>/types` 做类型导入。
- `README.md` 和 `demo.md`：API、限制与最小用法。README **必须列出未支持的 Naive UI props**。
- `Demo.vue` 和 `demo.json`：可运行示例、标题和分类（`basic`、`layout`、`form`、`display`、`feedback` 或 `navigation`）。在真实示例元素上标记一次 `data-demo-source`，生成器从该元素提取代码片段，不另写字符串。示例通过公开包名导入组件；组件标签采用 `N` 加目录名的 PascalCase（如 `checkbox-group` 对应 `NCheckboxGroup`）。
- `output.snap`：原生 WXML、WXSS、JSON 和相关 JS 契约，由 UI 包自己的测试验证。使用 `pnpm --filter fuckmp-ui test --update` 更新并审查快照。

新增组件只创建上述目录文件，然后运行 `pnpm generate:ui`。导出表、测试组件清单、展示目录、详情页和标题不手工维护；构建前用 `pnpm check:ui-generated` 检查生成物。

以 `fmp-ui-<name>` 命名根类，使用 `--` 和 `__` 区分状态和内部节点。用 `<style scoped fmp-css-vars="preserve">` 保留运行时 CSS 变量及其默认值，例如 `var(--fmp-ui-primary-color, #18a058)`。默认浅色对齐 Naive UI：主色 `#18a058`、信息 `#2080f0`、警告 `#f0a020`、错误 `#d03050`、圆角 `3px`、中号控件高度 `34px`、正文字号 `14px`。自定义属性须对使用处可见；不能假定页面样式自动穿透隔离组件。

CSS 中的 `px` 默认原样保留，表示逻辑像素，不是单个物理像素。如需随屏宽缩放，可直接写 `rpx`，或在 `vue3mp.config.json` 中设置 `"css": { "pxToRpx": true }`，恢复样式表中 `1px → 2rpx` 的转换。

## 原生优先

- **内联：** 例如 Space。仅依赖 props、可编译的模板和 scoped WXSS 时使用 `fmp-mode="inline"`。不产生原生组件注册或额外 JS；不能内联的调用会在编译期报错，而不是偷偷引入运行时。
- **原生组件：** 有事件、自有状态、`defineModel` 或 `provide/inject` 时使用 `fmp-mode="native"`。用 `v-model:value` 等命名模型；组件本身不引入 Vue 渲染器。声明为 Boolean 的小程序组件属性（如 `disabled`）可使用简写。
- **WXSS：** 不写 `*` 选择器；使用类定位直接子项。包内字体和背景图应通过相对 `url()` 引用，编译器会内联成 data URI；超过 64 KiB 会告警。WXML 图片及 WXS 模块继续复制到产物。避免在多个页面重复内联大资源。
- **WXML / WXS：** 不在 WXML 插值中生成 `&quot;` 或反斜杠转义，不依赖 WXS 字符串中的反斜杠转义。让编译器处理含引号或实体的静态值；不要手写不受支持的表达式或 `for…in`。
- **Relations：** 组和项优先走最近祖先。调用方提供的 slot 内容可链接；中间组件**自身模板**中的项不能通过 slot 祖先获得关系，缺失的注入会降级。注入绑定（含 ref 默认值）只读；通过提供方函数写回。

## 开发与验收

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm type-check
pnpm --filter fuckmp-ui test
pnpm check:ui-generated
pnpm build:ui-showcase
```

展示页参照 [touchwx](https://github.com/uileader/touchwx) 的分类索引和独立组件示例，只从公开的 `fuckmp-ui/*` 子路径导入组件。`pnpm build:ui-showcase` 自动构建当前仓库的 CLI，再用游客 AppID 构建展示页，不依赖工作区 bin 链接。如需指定 AppID，可在编译 CLI 后运行 `pnpm --filter fuckmp-ui-showcase exec node ../../dist/cli/index.js build --app-id <AppID> --clean`。

用微信开发者工具打开 `examples/ui-showcase/dist`，逐页验证导航、API 示例及原生交互。Node 快照和模拟事件不能替代 DevTools 或真机验收。
