# 微信原生行为与最小复现

这里是验收事实，不是所有版本的 API 保证。下表的“模拟器”均指 Linux 微信开发者工具 **2.02.2609250**、游客模式、基础库 **3.18.1**；“静态”指同版工具内的 `wcc` / `wcsc`。**以下各条均未测真机**。此前真机因占位 AppID 无法运行、macOS CLI 冒烟只验证启动，见 [TODO](../TODO.md#后续约束--可选验收)。

## setData 与组件

编译器约定见 [Native-first 运行时边界](../native-first-runtime-boundary.md)。

| 条件 | 实测环境 | 行为 / 最小复现 |
| --- | --- | --- |
| 索引 vs 数字对象键 | 模拟器（第 2/3 期 t22、t29） | 数组发 `{"list[0]":100}` 正常回写首项。普通对象 `byId={7:{name:'a'},x:{name:'x'}}` 上，`byId[7].name` 会把对象变数组并丢掉 `x`；`byId.7.name` 保持对象和其他键。 |
| 数组长度变化 | 模拟器（第 3 期 t22） | `[3,1,2].splice(0,1)` 观察到编译器发布整数组 `list:[1,2]`，视图一致且未发 `list.length`；这不是对直接写原生 `setData({'list.length':…})` 的验证。 |
| detached 后回调 | 模拟器（第 3 期原生对照） | 父页用 `wx:if` 卸载子组件；卸载前排入、`lifetimes.detached` 内、卸载后执行的原生 `setData` 回调都触发。编译器桥接应独立清理批次，不能依赖宿主停止回调。 |
| 全量 observer | 模拟器（第 5 期原生对照） | `observers['**']` 对依次传入的 `{x:1}`、`{x:1}`、`{y:2}` 都回调；`setData({})` 不回调。 |
| 空 Boolean 属性 | 模拟器（第 5 期原生对照） | Boolean property 默认 false 时，原生 `round=""` 收到 false；不等价 Vue 的裸布尔 prop。 |
| relations 祖先与插槽 | 模拟器（第 5 期 t35） | 两层 group 仅最近一层链接；跨普通 Pass 插槽和 Wrap 的调用方插槽可以链接；Wrap 自身模板内的子项不能链接到外组。 |
| isolated 组件透传 | 模拟器（第 5 期原生对照） | 原生组件声明属性 `fmp-attr-x6964`，绑定 `bind:fmpattrs746170`，配置 `externalClasses: ['fmp-attrs-class']`，实测属性、事件、外部类都生效，组件自身样式保留。 |

## WXML、WXS、WXSS

编译约定见[模板编译契约](../native-template-contract.md)。

| 条件 | 实测环境 | 行为 / 最小复现 |
| --- | --- | --- |
| Mustache 中的 `&quot;` | 静态、模拟器（第 4 期原生对照） | `<radio value="a" checked="{{x === &quot;a&quot;}}"/>` 令 wcc 触发 SIGSEGV，可无 stderr 且零产物；模拟器报 WXML 编译错误。单引号比较对照通过。 |
| 属性引号及撇号 | 模拟器（第 4 期 v5 t32/引号探针） | 选中有 `it's`、`say "hi"` 的 Radio，值含真正的引号，不是 `\\x22` 字面文本。特殊值用 WXS 常量回写；不能据此宣称直接在 Mustache 用反斜线转义也可用。 |
| 静态实体 | 模拟器（第 4 期原生对照） | 裸 `<view>静态 &lt;b&gt; &#123;&#123;x}}</view>` 显示实体拼写；编译器 v5 产物显示字面 `静态 <b> {{x}}`。不推及所有属性和解码选项。 |
| 单项数组包装 | 模拟器（第 4 期原生对照） | `wx:for="{{[expr]}}"` 包装实际渲染一次；无 key 时控制台给出 `wx:key` 性能提示。 |
| WXS 数组和正则 | 模拟器（第 5 期原生对照） | `value.constructor === 'Array'` 对数组为 true、普通对象为 false；`getRegExp` 的样本前瞻把 `background:url(a;b);color:red` 仅按括号外的分号拆分。 |
| WXSS 通配子选择器 | 静态（第 4 期原生对照） | `.fmp-ui-flex-items > * { margin:5rpx; }` 令 wcsc 退出 1、零产物，即使 stderr 说 `error file count: 0`；`> view` 对照通过。 |
| 包内 TTF、SVG | 模拟器（第 5 期 fixture 8） | 本地 TTF、WXSS 本地 SVG 背景加载失败；同字节改 data URI 后 `A` 渲染为替换字形 ★、背景显红。WXML `<image>` 的本地 SVG 和 WXS 相对 `require` 正常。 |
| 缺 WXS 输入 | 静态（第 5 期 fixture 8 对照） | 给 wcc 只传 WXML，漏传相对引用的 `flags.wxs`：退出 0 但 stderr 有 `flags.wxs not found`。显式传全 WXS 后 stderr 空。 |

WXS 对象遍历目前按键数组做下标循环，详见[注入实现约定](../native-first-runtime-boundary.md#provide--inject)。这里不把“本轮没有使用 `for…in`”推断为独立原生路径已经验过。
