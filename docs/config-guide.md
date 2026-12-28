# Vue3 微信小程序编译器配置指南

## 配置文件概述

Vue3 微信小程序编译器支持通过配置文件自定义编译行为和生成的小程序配置。配置文件原生支持 TypeScript（`.ts` / `.mts`）、ESM JavaScript（`.mjs` / `.js`）与 JSON（`.json`）格式，推荐使用 `import { defineConfig } from 'fuckmp'` 获得完整类型提示。

编译参数（如 `input`、`output`、`appId`、`optimization`）与原生应用配置可在同一份 `fuckmp.config.ts`（或 `vue3mp.config.js`）中维护，用 `fuckmp build --config fuckmp.config.ts` 显式加载；`dev` 也接受相同选项。未显式传入 `--config` 时，生成应用、页面、组件和项目 JSON 按下列顺序自动查找项目配置。

## 项目配置文件查找顺序

生成原生配置时，编译器按以下顺序查找项目配置文件（优先级从高到低）：

1. `fuckmp.config.ts` / `fuckmp.config.mts` / `fuckmp.config.js` / `fuckmp.config.mjs` / `fuckmp.config.json` ✅
2. `vue3mp.config.js` / `vue3mp.config.mjs` / `vue3mp.config.ts` / `vue3mp.config.mts` / `vue3mp.config.json` ✅
3. `.vue3mprc.js` / `.vue3mprc.ts` / `.vue3mprc.json` ✅

```ts
import { defineConfig } from 'fuckmp'

export default defineConfig({
  input: 'src',
  output: 'dist',
  appId: 'touristappid',
  app: {
    componentFramework: 'glass-easel',
    lazyCodeLoading: 'requiredComponents'
  }
})
```

## 配置文件结构

```json
{
  "app": {
    // 应用级配置
  },
  "pages": {
    // 页面级配置
  },
  "components": {
    // 组件级配置
  },
  "project": {
    // 项目配置
  }
}
```

## 详细配置选项

### 样式单位转换（`css.pxToRpx`）

从第 7 期起，`css.pxToRpx` 默认是 `false`：生成 WXSS 时保留样式表中的 `px`，尺寸不会像 `rpx` 那样随屏宽缩放。需要随屏宽缩放时，可以直接写 `rpx`，也可以在现有项目配置的顶层显式开启转换（`1px → 2rpx`）。例如，使用 `vue3mp.config.json` 的项目可以加入：

```json
{
  "css": {
    "pxToRpx": true
  }
}
```

使用编译器 API 时，也可以传入 `createCompiler({ css: { pxToRpx: true } })`。显式传入的值（包括 `false`）优先于自动查找的项目配置。WXSS 单位转换不会预计算 `calc()`；开启后只换算表达式中的 `px` 字面量，其余单位、百分比和运算保持不变。例如 `calc(100% - 10px)` 变成 `calc(100% - 20rpx)`。

### 应用配置 (app)

应用配置对应小程序的 `app.json` 文件：

```json
{
  "app": {
    "appid": "wx1234567890abcdef",
    "window": {
      "navigationBarBackgroundColor": "#007bff",
      "navigationBarTextStyle": "white",
      "navigationBarTitleText": "我的小程序",
      "backgroundColor": "#f8f9fa",
      "backgroundTextStyle": "light",
      "enablePullDownRefresh": true,
      "onReachBottomDistance": 100
    },
    "tabBar": {
      "color": "#666666",
      "selectedColor": "#007bff",
      "backgroundColor": "#ffffff",
      "borderStyle": "white",
      "list": [
        {
          "pagePath": "pages/index/index",
          "text": "首页",
          "iconPath": "images/home.png",
          "selectedIconPath": "images/home-active.png"
        },
        {
          "pagePath": "pages/profile",
          "text": "我的"
        }
      ]
    },
    "networkTimeout": {
      "request": 10000,
      "downloadFile": 10000,
      "uploadFile": 10000,
      "connectSocket": 10000
    },
    "debug": true,
    "subpackages": [
      {
        "root": "packageA",
        "name": "pack1",
        "pages": [
          "pages/cat",
          "pages/dog"
        ],
        "independent": false
      }
    ]
  }
}
```

#### window 配置选项

| 属性 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| navigationBarBackgroundColor | string | #ffffff | 导航栏背景颜色 |
| navigationBarTextStyle | string | black | 导航栏标题颜色，仅支持 black / white |
| navigationBarTitleText | string | - | 导航栏标题文字内容 |
| backgroundColor | string | #ffffff | 窗口的背景色 |
| backgroundTextStyle | string | dark | 下拉 loading 的样式，仅支持 dark / light |
| enablePullDownRefresh | boolean | false | 是否开启当前页面下拉刷新 |
| onReachBottomDistance | number | 50 | 页面上拉触底事件触发时距页面底部距离 |

#### tabBar 配置选项

| 属性 | 类型 | 说明 |
|------|------|------|
| color | string | tab 上的文字默认颜色 |
| selectedColor | string | tab 上的文字选中时的颜色 |
| backgroundColor | string | tab 的背景色 |
| borderStyle | string | tabbar 上边框的颜色，仅支持 black / white |
| list | Array | tab 的列表，最少 2 个、最多 5 个 tab |

只有显式配置 `app.tabBar.list` 才会启用标签栏；普通页面不会依据文件名变成 Tab 页。列表按配置顺序选取最多 5 个实际存在的主包页面，忽略重复、缺失或分包路由；不足 2 项时不生成 `tabBar`。可在各项中填写 `iconPath` 和 `selectedIconPath`。

### 页面标题映射 (pageTitles)

配置页面名称到中文标题的映射，用于自动生成 tabBar 和页面配置：

```json
{
  "pageTitles": {
    "index": "首页",
    "home": "首页",
    "profile": "个人中心",
    "user": "用户",
    "mine": "我的",
    "setting": "设置",
    "about": "关于",
    "help": "帮助",
    "feedback": "反馈"
  }
}
```

**修复说明**：移除了硬编码的页面标题映射，现在用户可以通过配置文件自定义页面标题。编译器会根据页面文件名自动查找对应的中文标题。

### 页面配置 (pages)

页面配置对应各个页面的 `.json` 文件：

```json
{
  "pages": {
    "pages/index/index": {
      "navigationBarTitleText": "首页",
      "enablePullDownRefresh": true,
      "backgroundColor": "#f5f7fa",
      "disableScroll": false,
      "usingComponents": {
        "custom-component": "../../components/custom/index"
      }
    },
    "pages/profile/index": {
      "navigationBarTitleText": "个人中心",
      "enablePullDownRefresh": false,
      "backgroundColor": "#ffffff"
    }
  }
}
```

#### 页面配置选项

| 属性 | 类型 | 说明 |
|------|------|------|
| navigationBarBackgroundColor | string | 导航栏背景颜色 |
| navigationBarTextStyle | string | 导航栏标题颜色 |
| navigationBarTitleText | string | 导航栏标题文字内容 |
| backgroundColor | string | 窗口的背景色 |
| backgroundTextStyle | string | 下拉 loading 的样式 |
| enablePullDownRefresh | boolean | 是否开启下拉刷新 |
| onReachBottomDistance | number | 上拉触底事件触发时距页面底部距离 |
| disableScroll | boolean | 设置为 true 则页面整体不能上下滚动 |
| usingComponents | Object | 页面自定义组件配置 |

### 组件配置 (components)

组件配置对应各个组件的 `.json` 文件：

```json
{
  "components": {
    "components/UserCard": {
      "component": true,
      "styleIsolation": "isolated",
      "usingComponents": {
        "sub-component": "../SubComponent/index"
      },
      "options": {
        "addGlobalClass": false,
        "styleIsolation": "isolated",
        "virtualHost": false
      }
    },
    "components/LoadingSpinner": {
      "component": true,
      "styleIsolation": "shared",
      "options": {
        "addGlobalClass": true,
        "styleIsolation": "shared",
        "virtualHost": true
      }
    }
  }
}
```

#### 组件配置选项

| 属性 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| component | boolean | true | 声明这是一个自定义组件 |
| styleIsolation | string | isolated | 样式隔离选项 |
| usingComponents | Object | {} | 组件所使用的自定义组件 |
| options | Object | {} | 组件选项配置 |

#### options 配置选项

| 属性 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| addGlobalClass | boolean | false | 表示页面样式将影响到自定义组件 |
| styleIsolation | string | isolated | 样式隔离选项 |
| virtualHost | boolean | false | 使自定义组件内部的第一层节点能够响应 flex 布局 |

多 slot 支持由编译器在生成的 JS 中通过 `Component({ options: { multipleSlots: true } })` 自动启用，不在这里配置。

#### styleIsolation 选项

- `isolated` - 表示启用样式隔离，在自定义组件内外，使用 class 指定的样式将不会相互影响
- `apply-shared` - 匹配的 `app.wxss` 和页面非 scoped 样式可作用到自定义组件，但组件自身的样式不会反向影响页面
- `shared` - 表示页面 wxss 样式将影响到自定义组件，自定义组件 wxss 中指定的样式也会影响页面和其他设置了该选项的自定义组件

只有页面的 scoped `:deep()` 能将静态命中路径上默认的 `isolated` 改为 `apply-shared`；组件中的规则不会触发这项调整。在 `components.<组件路径>.styleIsolation` 或该项的 `options.styleIsolation` 显式设置 `isolated`，可阻止经过该组件的路径触发自动调整。详见[样式隔离迁移说明](migration-guide.md#深层选择器与样式隔离)。

### 项目配置 (project)

项目配置对应 `project.config.json` 文件：

```json
{
  "project": {
    "description": "Vue3 微信小程序项目",
    "projectname": "my-miniprogram",
    "packOptions": {
      "ignore": [
        {
          "type": "file",
          "value": ".eslintrc.js"
        }
      ]
    },
    "setting": {
      "urlCheck": false,
      "es6": true,
      "enhance": true,
      "postcss": true,
      "minified": false,
      "newFeature": true,
      "coverView": true,
      "autoAudits": false,
      "showShadowRootInWxmlPanel": true,
      "scopeDataCheck": false,
      "checkInvalidKey": true,
      "checkSiteMap": true,
      "uploadWithSourceMap": true,
      "compileHotReLoad": true,
      "useMultiFrameRuntime": true,
      "useApiHook": true,
      "useApiHostProcess": true
    },
    "compileType": "miniprogram",
    "libVersion": "3.8.12",
    "condition": {
      "miniprogram": {
        "list": [
          {
            "desc": "首页",
            "pathName": "pages/index/index",
            "query": "",
            "scene": 1001
          }
        ]
      }
    }
  }
}
```

## 配置示例

### 基础配置示例

```json
{
  "app": {
    "window": {
      "navigationBarBackgroundColor": "#007bff",
      "navigationBarTextStyle": "white",
      "navigationBarTitleText": "我的应用"
    }
  }
}
```

### 完整配置示例

参考[示例项目的配置](../examples/real-miniprogram/vue3mp.config.js)。

## 配置优先级

1. **用户配置优先**: 用户配置文件中的设置会覆盖默认配置
2. **页面级覆盖应用级**: 页面配置会覆盖应用配置中的相同选项
3. **组件级独立**: 组件配置独立生效，不会被其他配置覆盖

## 注意事项

1. **路径格式**: 所有路径都使用相对路径，以项目根目录为基准
2. **配置格式**: JSON 配置文件必须是有效 JSON；TypeScript 与 JavaScript 配置文件需通过 `export default` 或 `export default defineConfig({...})` 导出同步配置对象
3. **项目级合并**: `project.setting`、`project.packOptions`、`project.condition` 等字段会与默认 `project.config.json` 深度合并，未指定 `libVersion` 时默认使用 `3.8.12`
4. **编码格式与大小写**: 配置文件必须使用 UTF-8 编码，所有配置项名称大小写敏感

## 常见问题

### Q: 配置文件不生效怎么办？

A: 请检查：
1. 配置文件是否在项目根目录（或是否通过 `--config` 显式传入路径）
2. 配置格式是否正确（JSON 语法，或 TS / ESM JS `export default` 对象）
3. 配置项名称是否正确
4. 重新编译项目

### Q: 如何调试配置问题？

A: 使用 `--verbose` 参数运行编译器，查看详细的配置加载日志：

```bash
fuckmp build --config fuckmp.config.ts --verbose
```

### Q: 支持哪些配置文件格式？

A: 原生支持 TypeScript（`.ts` / `.mts`）、ESM JavaScript（`.mjs` / `.js`）与 JSON（`.json`）同步对象配置。
