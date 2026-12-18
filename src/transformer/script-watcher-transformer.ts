/**
 * 将静态分析后的 Vue watch/watchEffect/onWatcherCleanup 转换为原生小程序实现：
 * - onLoad (Page) / lifetimes.attached (Component) 初始化快照并挂载 setData 后依赖比较
 * - Component props 同步注册原生 observers
 * - onUnload (Page) / lifetimes.detached (Component) 自动停止并执行 cleanup
 * - 支持 stop() 句柄、immediate、deep、once、onWatcherCleanup / onCleanup
 */

import type { NativeWatcherSpec } from '@/parser/script-watcher-utils.js'
import type { TransformContext } from '@/types/index.js'
import { NATIVE_INJECT_PROPERTY } from '@/parser/script-provide-inject-utils.js'

export function applyNativeWatchers(
  specs: NativeWatcherSpec[],
  context: TransformContext
): void {
  if (!specs.length) return

  const declaredProps = Object.keys(context.props).filter(prop => prop !== NATIVE_INJECT_PROPERTY)
  const entriesCode = specs.map((spec) => `{
      kind: ${JSON.stringify(spec.kind)},
      getter: ${spec.sourceGetterCode},
      triggerRefs: ${JSON.stringify(spec.triggerRefs)},
      cb: ${spec.callbackCode},
      immediate: ${spec.immediate},
      deep: ${spec.deep},
      sourceDepths: ${JSON.stringify(spec.sourceDepths)},
      observedProps: ${JSON.stringify(spec.allProps ? [...new Set([...declaredProps, ...spec.observedProps.filter(prop => prop !== '*')])] : spec.observedProps)},
      once: ${spec.once},
      isMultiSource: ${spec.isMultiSource},
      shallowResult: ${spec.shallowResult},
      ${spec.containerDepth ? `containerDepth: ${spec.containerDepth},\n      ` : ''}${spec.containerSources ? `containerSources: ${JSON.stringify(spec.containerSources)},\n      ` : ''}
      ${spec.allProps ? `propsKeys: ${JSON.stringify(declaredProps)},\n      ` : ''}${spec.directProp && !spec.deep ? `directProp: ${JSON.stringify(spec.directProp)},\n      ` : ''}flush: ${JSON.stringify(spec.flush)},
      active: true,
      cleanups: [],
      prev: undefined,
      prevKey: undefined
    }`).join(',\n    ')

  context.nativeWatcherEntries = `function() { return [${entriesCode}]; }`

  // 暴露具名 stop 句柄为实例方法
  specs.forEach((spec, index) => {
    if (spec.stopHandle) {
      context.methods[spec.stopHandle] = {
        params: [],
        isAsync: false,
        body: `() => {\n    this._stopWatcher(${index});\n  }`
      }
    }
  })

  // 挂载到原生生命周期
  const mountHook = context.isPage ? 'onLoad' : 'attached'
  const unmountHook = context.isPage ? 'onUnload' : 'detached'

  context.lifecycle[mountHook] = context.lifecycle[mountHook]
    ? `this._initWatchers();\n${context.lifecycle[mountHook]}`
    : 'this._initWatchers();'

  context.lifecycle[unmountHook] = context.lifecycle[unmountHook]
    ? `try {\n${context.lifecycle[unmountHook]}\n} finally { this._stopAllWatchers(); }`
    : 'this._stopAllWatchers();'

  // Component props 监听器同步注册原生 observers
  if (!context.isPage) {
    const allObservedProps = new Set<string>()
    for (const spec of specs) {
      for (const prop of spec.allProps ? [...declaredProps, ...spec.observedProps.filter(prop => prop !== '*')] : spec.observedProps) {
        allObservedProps.add(prop)
      }
    }
    for (const prop of allObservedProps) {
      if (!context.watch[prop]) {
        context.watch[prop] = `function() {\n    if (typeof this._queueWatchers === 'function') {\n      this._queueWatchers();\n    }\n  }`
      }
    }
  }
}
