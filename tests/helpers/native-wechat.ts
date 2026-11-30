import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { parse } from 'node-html-parser'
import { vi } from 'vitest'

export async function loadWeChatRegistration(
  output: string, path: string, register: 'App' | 'Component' | 'Page',
  runtimeModules = new Map<string, { exports: unknown }>()
) {
  const jsPath = join(output, path + '.js')
  const [js, wxml] = await Promise.all([
    readFile(jsPath, 'utf8'),
    register === 'App' ? '' : readFile(join(output, path + '.wxml'), 'utf8')
  ])
  const runtimeRequest = js.match(/require\('([^']*\/runtime-injection\.js)'\)/)?.[1]
  if (!runtimeRequest) throw new Error('Missing runtime dependency')
  const runtimePath = join(dirname(jsPath), runtimeRequest)
  const runtime = await readFile(runtimePath, 'utf8')
  const cached = runtimeModules.get(runtimePath)
  const module = cached ?? { exports: {} }
  const registration = vi.fn()
  const context = createContext({
    console,
    module,
    [register]: registration,
    require(id: string) {
      if (id !== runtimeRequest) throw new Error(`Unexpected dependency: ${id}`)
      return module.exports
    }
  })
  if (!cached) {
    runInContext(`(function(module) {\n${runtime}\n})(module)`, context)
    runtimeModules.set(runtimePath, module)
  }
  runInContext(js, context)
  if (registration.mock.calls.length !== 1) throw new Error(`Expected one ${register} registration`)
  const options = registration.mock.calls[0]![0]
  return { options, wxml, js, runtime }
}

const pendingRenders = new Set<Promise<void>>()

function applyNativePatch(data: Record<string, unknown>, patch: Record<string, unknown>) {
  for (const [key, value] of Object.entries(patch)) {
    const parts = [...key.matchAll(/\[(\d+)\]|([^.[\]]+)/g)].map(([, index, prop]) =>
      index === undefined ? prop! : Number(index))
    const parent = parts.slice(0, -1).reduce((target, part, index) => {
      const array = typeof parts[index + 1] === 'number'
      const child = target[part]
      if (!child || typeof child !== 'object' || Array.isArray(child) !== array) {
        return (target[part] = array ? [] : {})
      }
      return child as Record<string, unknown>
    }, data)
    parent[parts.at(-1)!] = structuredClone(value)
  }
}

export function createWeChatInstance(options: any, props: Record<string, unknown> = {}, onRender?: () => void) {
  const properties = {
    ...Object.fromEntries(Object.entries<{ value: unknown }>(options.properties ?? {}).map(([key, prop]) => [key, prop.value])),
    ...props
  }
  const data = { ...structuredClone(typeof options.data === 'function' ? options.data() : options.data), ...properties }
  const viewData = structuredClone(data)
  const instance = {
    ...options,
    ...options.methods,
    data,
    viewData,
    properties,
    triggerEvent: vi.fn(),
    setData: vi.fn((patch: Record<string, unknown>, callback?: () => void) => {
      if (instance.setData === setData) applyNativePatch(data, patch)
      applyNativePatch(viewData, patch)
      if (callback) {
        const render = new Promise<void>(resolve => {
          setImmediate(() => {
            try {
              onRender?.()
              callback()
            } finally {
              resolve()
            }
          })
        })
        pendingRenders.add(render)
        void render.then(() => pendingRenders.delete(render))
      }
    })
  }
  const { setData } = instance
  return instance
}

export function runWeChatLifecycle(instance: any, name: string, ...args: unknown[]) {
  return (instance.lifetimes?.[name] ?? instance[name])?.apply(instance, args)
}

export async function flushWeChatWatchers(): Promise<void> {
  do {
    await new Promise<void>(resolve => setImmediate(resolve))
  } while (pendingRenders.size > 0)
}

export function dispatchWeChatEvent(
  instance: ReturnType<typeof createWeChatInstance>, wxml: string, selector: string, type: string,
  detail?: unknown, scope: Record<string, unknown> = {}
) {
  const element = parse(wxml).querySelector(selector)
  if (!element) throw new Error(`Missing event target: ${selector}`)
  const handler = ['bind:', 'bind', 'catch:', 'catch', 'capture-bind:', 'capture-catch:']
    .map(prefix => element.getAttribute(prefix + type)).find(Boolean)
  if (!handler) throw new Error(`Missing ${type} binding: ${selector}`)
  const dataset = Object.fromEntries(Object.entries(element.attributes).flatMap(([key, value]) => {
    if (!key.startsWith('data-')) return []
    const expression = value.match(/^\{\{\s*([\w$.]+)\s*\}\}$/)
    const evaluated = expression ? expression[1]!.split('.').reduce((data, part) => data?.[part], { ...instance.data, ...scope }) : value
    return [[key.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()), evaluated]]
  }))
  return instance[handler]({ type, currentTarget: { dataset }, detail })
}
