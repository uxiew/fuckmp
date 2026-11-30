# FuckMP UI 展示页

从仓库根目录运行 `pnpm install --frozen-lockfile`，再运行 `pnpm build:ui-showcase`。在微信开发者工具中导入 `examples/ui-showcase/dist`，默认使用游客 AppID，可用命令行选项 `--app-id` 指定自己的 AppID。

结构参考 [touchwx](https://github.com/uileader/touchwx)：首页按类别组织组件，详情页把可交互示例、状态和可复制的模板片段放在一起。展示页仅通过公开的 `fuckmp-ui/*` 子路径引用组件。
