# 手写 WXS

WXS 是微信小程序的视图层脚本，适合模板格式化和原生手势处理。它不是 `<script setup>` 里的逻辑层 JavaScript：编译器不会把普通业务 JS 转成 WXS，也不能从逻辑层脚本调用 WXS 模块。

## 声明模块

下面三种声明方式任选其一。声明后，在同一个 SFC 的模板中写 `<text>{{ fmt.number(12) }}</text>`。

**1. `<wxs>`**：可写在 SFC 顶层或 `<template>` 内。

```vue
<wxs module="fmt">
module.exports = { number: function (n) { return n + 1; } };
</wxs>
```

也可写 `<wxs module="fmt" src="./fmt.wxs" />`。用 `src` 时不要再写内联代码；模块名和路径都必须是静态属性。

**2. `<script lang="wxs">`**：在 SFC 顶层单独声明，不替换普通的 `<script setup>`。

```vue
<script lang="wxs" module="fmt">
module.exports = { number: function (n) { return n + 1; } };
</script>
```

**3. 在 `<script setup>` 中默认导入**：不能用具名导入、命名空间导入或在脚本中读取该绑定。

```vue
<script setup>
import fmt from './fmt.wxs'
</script>
```

外部文件 `fmt.wxs`：

```js
module.exports = { number: function (n) { return n + 1; } };
```

**TypeScript 项目**：`fuckmp` 提供了 `*.wxs` 的兜底声明，需显式加载 `fuckmp/wxs`。TypeScript 脚手架已生成 `src/env.d.ts`；已有项目可将下面这行放在 TypeScript 已包含的声明文件顶部（例如 `src/env.d.ts`）：

```ts
/// <reference types="fuckmp/wxs" />
```

这种方式不会影响 `@types/*` 的自动加载。如果已有自己的 `*.wxs` 声明，保留它，不要再加载包内的兜底声明。

也可以在 `tsconfig.json` 的 `compilerOptions.types` 中加入 `"fuckmp/wxs"`。一旦设置该数组，TypeScript 就不会再自动加载未列出的 `@types/*` 全局类型，因此请保留已有项，并补上仍需作为全局类型加载的项。

```vue
<script setup lang="ts">
import fmt from './fmt.wxs'
</script>

<template>
  <text>{{ fmt.number(12) }}</text>
</template>
```

`vue-tsc` 能识别 SFC 中的导入，`tsc` 也能识别普通 `.ts` 文件中的同样导入。默认导出的类型是 `any`，不会根据 WXS 源码提示成员名或检查调用签名。**能通过类型检查不代表能在逻辑层执行**；实际使用时，WXS 模块仍只在视图层运行。

模块名以英文字母或下划线开头，后续可用英文字母、数字和下划线。同一 SFC 内不能重名，也不能与脚本绑定、props 或编译器保留名（如 `wxsH`、`fmpBindings*`）冲突。

## require 与语法限制

```js
var dep = require('./dep.wxs');
module.exports = dep;
```

- `require` 只接受一个静态字符串，必须显式带 `.wxs` 后缀。不支持动态路径、拼接、缺失文件或其他文件类型；循环依赖会在闭合环的 `require` 处报错。
- `./`、`../` 相对于声明所在的源文件（内联块是 `.vue`，独立模块是 `.wxs`）。`/utils/dep.wxs` 从项目的**编译输入根目录**解析，不是磁盘绝对路径。编译器也支持配置好的路径别名和可解析的 npm 路径（如 `some-package/dep.wxs`）。这些是编译器的解析规则：产物会复制依赖，并按实际输出位置改写为相对路径。
- 建议手写分号。编译器会为内联 WXS 和需要改写依赖路径的独立 WXS 补齐语句分号；无需改写路径的独立文件原样复制。

用 `var`、普通 `function` 和 `module.exports`。编译器会拒绝 `let`／`const`、箭头函数、模板字符串、类、解构、剩余或展开语法、默认参数、对象简写、对象方法简写和计算属性，以及可选链、`async`／生成器、`for…of`、BigInt、`**`、`??`、`&&=` 和 `||=`。也会拒绝 `for…in`、正则字面量、内置 `new Date()` 和 `try/catch/finally`。正则和日期请用微信 WXS 的 `getRegExp()`、`getDate()`，异常在逻辑层处理。这些是编译期检查；未被拦截的写法不一定能在微信 WXS 中运行。

## 绑定原生事件

在原生元素上绑定模块的静态点号成员，不加括号。编译器直接生成 WXML 绑定，不生成逻辑层 JS 包装。

| Vue 写法 | WXML 产物 |
| --- | --- |
| `@tap="m.tap"` | `bindtap="{{m.tap}}"` |
| `@touchmove.stop="m.move"` | `catchtouchmove="{{m.move}}"` |
| `@touchstart.capture="m.tap"` | `capture-bind:touchstart="{{m.tap}}"` |
| `@touchstart.capture.stop="m.tap"` | `capture-catch:touchstart="{{m.tap}}"` |

只支持 `.stop`、`.capture` 及其组合；是否冒泡或捕获取决于微信的事件规则。不支持 `m.tap()`、`m['tap']`、`.once`、`.prevent` 等其他修饰符或自定义组件标签上的 WXS 监听。识别到不支持的 WXS 监听时，编译器发出警告并省略该绑定。原生属性变化监听可写成 `<view :change:prop="m.onPropChange" :prop="value" />`。

## callMethod 与 setStyle 的诊断

下面的例子把样式操作放在视图层，把业务回调放在逻辑层：

```vue
<template>
  <view @tap="m.tap">点我</view>
</template>

<script setup>
function onTap() {
  console.log('WXS tap')
}
</script>

<wxs module="m">
function tap(event, ownerInstance) {
  event.instance.setStyle({ 'background-color': '#ffe678' });
  ownerInstance.callMethod('onTap');
}
module.exports = { tap: tap };
</wxs>
```

- **`callMethod`**：在实际承载 WXML 的页面或原生组件里定义可被调用的逻辑层方法。对名为 `ownerInstance` 的接收者或普通函数第二个参数上的直接调用（也支持 `owner['callMethod']('onTap')`），编译器检查第一个实参是字符串字面量时能否找到对应方法。找不到会在 WXS 调用处标注源文件和行号，例如 `WXS: callMethod 找不到逻辑层方法 "onTap"`。动态方法名、间接调用不做此检查。
- **`setStyle`**：微信 WXS 样式键用连字符，如 `background-color`。如果把对象字面量直接传给 `setStyle`，编译器会在驼峰键所在行警告，例如 `WXS: setStyle 样式键 backgroundColor 请使用连字符形式 'background-color'`，但不自动改写。变量传入的样式对象要自行检查。

## 内联组件中的模块名

符合内联条件的组件（例如使用 `fmp-mode="inline"` 的无状态单根组件）会把 WXS 模块带入承载它的 WXML，嵌套组件也一样。假如页面和子组件都声明了 `fmt`，两个模板仍各自使用 `fmt.number(12)`；编译器会在输出中给冲突模块加上可用的数字后缀（如 `fmt_2`），并同步改写该组件模板内的引用。不要在源码中依赖生成的名字；调用方传入的插槽内容仍使用调用方作用域。

内联不会创建子组件逻辑层实例，因此 `callMethod` 对应的方法要定义在承载该 WXML 的页面或原生组件。强制内联遇到不支持的写法（如组件内部的 `v-for`、WXS 监听的 `.prevent`）会报错，并指向阻塞写法的源文件和行号。
