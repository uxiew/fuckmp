# 原生 computed / watch 的变更判定

Page 和 Component 共用以下规则。原生桥使用编译期依赖，不做 Vue 的运行时依赖追踪。**缓存失效、值的身份、视图发布和 watcher 通知分别判定。**

1. **computed 值的身份。** 同一引用保持不变。不同引用的数组按长度和自有可枚举键比较，普通对象按自有可枚举键比较，顶层值用 `Object.is`；浅相等则保留旧引用，否则采用新值。其他对象按引用区分。浅相等不表示嵌套字段没变。与 Vue 不同：源变化导致 `evens` 返回内容相同的新数组时，Vue 的浅 `watch(evens)` 会触发，而这里不会。
2. **视图发布。** computed 在重新求值后将对象或数组用 `setData` 发布，即使保留了旧引用，以便视图收到原地修改，包括过滤列表项的字段变化。不以引用相等去重对象发布，也不维护额外的已发布快照。原始值未变则不重复发布。
3. **watcher 通知。** 非 deep 的单一 ref 或 computed 源按 `Object.is` 判断是否变化（computed 使用第 1 条确定的值）。多源数组和返回数组的 getter 按项比较；返回普通对象的 getter 按键浅比较。deep watcher 比较 JSON 快照：循环引用不能可靠比较；对象中的 `undefined` 和函数被省略，数组中的对应项转成 `null`；Date 按其 JSON 字符串比较，不能区分同内容的普通字符串。
4. **调度和循环。** 默认和 `flush: 'post'` 的更新在同一微任务合并，不保证与微信绘制的相对顺序；`flush: 'sync'` 同步运行。watcher 回调写入源数据可导致后续刷新轮次；单次刷新最多 16 轮，仍未稳定则告警并结束本次刷新。
5. **发布不是新的源写入。** computed 发布使用未包装的原生 `setData`，不会把正在刷新的 watcher 重新标为待运行，也不会再排一个刷新。源数据写入和属性观察器仍走原先的调度入口。
6. **缓存失效。** 编译时记录 ref、reactive 数据路径、prop 和其他 computed 的传递依赖。原生数据写入只使依赖路径与写入路径重叠的 computed 失效（包括父路径替换），无关更新不重算、不发布。组件为相应 prop 注册原生 observer，先刷新 computed，再通知 watcher。无法完整提取依赖（例如通过实例方法间接读取）时，会带文件和行号告警，并保守地在任意数据或 prop 更新时重算该 computed 及其下游。
7. **getter 和 setter。** 支持表达式或语句块 getter，以及带内联同步 `get`、`set` 的静态对象。依赖由 getter 决定。给可写 computed 的 `.value` 赋值调用 setter，不直接替换缓存；setter 写入源数据后按原规则刷新。不支持的 options 形态带文件和行号告警并返回 `null`；不能生成原生代码的 getter 或 setter 会报构建错误。
8. **ref 对象与别名。** 普通 `ref` 中的普通对象和数组沿用 `reactive` 的原生路径写入，修改字段也会发布，并使相关 computed 失效。删除键会发布其所在对象，而不是发送 `undefined`。数组下标用微信原生括号路径（如 `state.rows[0].name`）；数组原地方法及直接修改 `length` 均在修改后一次发布整个数组，不写 `.length` 路径。 `shallowRef` 只追踪整个 `.value` 替换。静态 `toRef` / `toRefs` 响应式属性别名读写源路径，支持如 `toRef(state.user, 'name')` 的静态嵌套访问。

Page / Component 回归矩阵位于 `tests/e2e/composition-api-native.test.ts`，同时检查原生 `setData` 记录、watcher 回调和循环告警。
