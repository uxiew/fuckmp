# FuckMP UI 展示页

从仓库根目录运行 `pnpm install --frozen-lockfile` 和 `pnpm build`，再运行 `pnpm build:ui-showcase`。展示页通过安装的 `fuckmp` bin 编译。在微信开发者工具中导入 `examples/ui-showcase/dist`，默认使用游客 AppID，可用命令行选项 `--app-id` 指定自己的 AppID。

结构参考 [touchwx](https://github.com/uileader/touchwx)：首页按类别组织组件，详情页把可交互示例、状态和可复制的模板片段放在一起。展示页仅通过公开的 `fuckmp-ui/*` 子路径引用组件。

修改各组件目录的 `Demo.vue` 和 `demo.json`，然后从仓库根目录运行 `pnpm generate:ui`。首页、详情页、标题和片段均自动生成。
