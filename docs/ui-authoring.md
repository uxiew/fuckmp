# UI 组件开发指南

## 包边界

`packages/ui` 是可独立发布的 `fuckmp-ui` 源码包；当前和编译器共用 pnpm workspace 以便快速迭代。它不依赖编译器，也不访问编译器内部目录。编译器通过通用包解析处理这些 SFC，不内置库路径或组件名。页面和组件只从 `fuckmp-ui/组件名` 导入，不直接引用包内文件。

每个 `packages/ui/src/<name>/` 目录包含：

- `Comp.vue`：组件入口，使用 Vue 3 `<script setup lang="ts">`。仅将这个 SFC 加入包的公开 `exports`。
- `types.ts`：本组件的 props 和内部共享类型，使用类型导入；保持 API 接近 Naive UI，明确当前支持的子集。
- `README.md` 和 `demo.md`：API、限制与最小用法。可运行的示例放到 `examples/ui-showcase/src/pages/<name>.vue`，通过真实包名使用组件。
- `output.snap`：原生 WXML、WXSS、JSON 和相关 JS 契约，由 `tests/e2e/ui-workspace.test.ts` 验证。产物变化时审查并更新快照，不手改生成的小程序文件。

以 `fmp-ui-<name>` 命名根类，使用 `--` 和 `__` 区分状态和内部节点。样式用 CSS 变量提供主题入口，并保留默认值，例如 `var(--fmp-ui-primary-color, #2458c6)`、`--fmp-ui-radius`。自定义属性须对使用处可见；不能假定页面样式自动穿透隔离组件。

## 原生优先

- **内联：** 例如 Space。仅依赖 props、可编译的模板和 scoped WXSS 时使用 `fmp-mode="inline"`。不产生原生组件注册或额外 JS；不能内联的调用会在编译期报错，而不是偷偷引入运行时。
- **原生组件：** 有事件、自有状态、`defineModel` 或 `provide/inject` 时使用 `fmp-mode="native"`。命名模型使用 `v-model:value`；组件本身不引入 Vue 渲染器。原生 Boolean prop 显式传 `:disabled="true"`，不要依赖输出为 `disabled=""` 的简写。
- **WXSS：** 不写 `*` 选择器；使用类定位直接子项。包内字体和背景图应通过相对 `url()` 引用，编译器会内联成 data URI；超过 64 KiB 会告警。WXML 图片及 WXS 模块继续复制到产物。避免在多个页面重复内联大资源。
- **WXML / WXS：** 不在 WXML 插值中生成 `&quot;` 或反斜杠转义，不依赖 WXS 字符串中的反斜杠转义。让编译器处理含引号或实体的静态值；不要手写不受支持的表达式或 `for…in`。
- **Relations：** 组和项优先走最近祖先。调用方提供的 slot 内容可链接；中间组件**自身模板**中的项不能通过 slot 祖先获得关系，缺失的注入会降级。注入绑定（含 ref 默认值）只读；通过提供方函数写回。

## 开发与验收

```sh
pnpm install --frozen-lockfile
pnpm exec vitest run tests/e2e/ui-workspace.test.ts
pnpm build:ui-showcase
```

展示页参照 [touchwx](https://github.com/uileader/touchwx) 的分类索引和独立组件示例。用微信开发者工具打开 `examples/ui-showcase/dist`，逐页验证导航、API 示例及原生交互。Node 快照和模拟事件不能替代 DevTools 或真机验收。
