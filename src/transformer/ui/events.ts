import type { TransformContext } from '@/types/index.js'
import type { TemplateTransformResult } from '../template-transformer.js'

export function camelizeUiName(name: string): string {
  return name.replace(/-([a-z])/g, (_, char: string) => char.toUpperCase())
}

export function resolveUiEventKey(events: Readonly<Record<string, string>> | undefined, name: string): string {
  return events && !Object.hasOwn(events, name) ? camelizeUiName(name) : name
}

interface Listener {
  prefix: string
  method: string
  model: boolean
  payload: 'detail' | 'value' | false
  dataset: string[]
  once: boolean
  prevent: boolean
}

export function collectInlineUiEvents() {
  const groups = new Map<string, { event: string; listeners: Listener[] }>()
  return { add, render }

  function add(attrs: string[], model: boolean, payload: Listener['payload'] | true, modifiers: string[] = []): string[] {
    const bindings = attrs.filter(attr => /^(?:capture-)?(?:bind|catch)[\w:-]+="[\w$]+"$/.test(attr))
    if (!bindings.length) return attrs
    const dataset = attrs.filter(attr => /^data-(?:arg\d+|fmp-args)=/.test(attr))
    for (const binding of bindings) {
      const match = binding.match(/^((?:capture-)?(?:bind|catch):?)([\w:-]+)="([\w$]+)"$/)
      if (!match) continue
      const [, prefix = '', event = '', method = ''] = match
      const key = prefix.startsWith('capture-') ? 'capture-' + event : event
      const group = groups.get(key) ?? { event, listeners: [] }
      group.listeners.push({ prefix, method, model, payload: dataset.length ? false : payload === true ? 'value' : payload, dataset,
        once: modifiers.includes('once'), prevent: modifiers.includes('prevent') })
      groups.set(key, group)
    }
    return attrs.filter(attr => !bindings.includes(attr) && !dataset.includes(attr))
  }

  function render(result: TemplateTransformResult, context: TransformContext): string[] {
    const datasetCount = [...groups.values()].reduce((count, { listeners }) =>
      count + listeners.filter(listener => listener.dataset.length).length, 0)
    let datasetIndex = 0
    return [...groups.values()].flatMap(({ event, listeners }) => {
      const [first] = listeners
      if (!first) return []
      if (listeners.length === 1 && !first.payload && !first.once && !first.prevent &&
        (!first.dataset.length || datasetCount === 1)) {
        return [`${first.prefix}${event}="${first.method}"`, ...first.dataset]
      }

      const handlers = result.inlineUiEventHandlers ??= new Map()
      let id = handlers.size
      let name: string
      do { name = `_fmpUiEvent${++id}` }
      while (result.eventHandlers.has(name) || Object.hasOwn(context.methods ?? {}, name))
      result.eventHandlers.set(name, name)
      const ordered = [...listeners.filter(listener => listener.model), ...listeners.filter(listener => !listener.model)]
      const returnIndex = ordered.reduce((last, listener, index) => !listener.model && !listener.payload ? index : last, -1)
      const attrs: string[] = []
      const calls = ordered.map(({ method, payload, dataset }) => {
        if (!dataset.length) return `this.${method}(${payload === 'value' ? 'event.detail.value' : payload === 'detail' ? 'event.detail' : 'event'})`
        const index = datasetIndex++
        const args = dataset.map(attr => {
          const end = attr.indexOf('=')
          const key = attr.slice(5, end).replace(/-([a-z])/g, (_, char: string) => char.toUpperCase())
          attrs.push(`data-fmp-ui${index}-${attr.slice(5)}`)
          return `${key}: event.currentTarget.dataset.fmpUi${index}${key[0]?.toUpperCase()}${key.slice(1)}`
        })
        return `this.${method}({ ...event, currentTarget: { ...event.currentTarget, dataset: { ...event.currentTarget.dataset, ${args.join(', ')} } } })`
      })
      const body = calls.map((call, index) => {
        const { once, prevent } = ordered[index]!
        const prefix = prevent ? 'event?.preventDefault?.(); ' : ''
        const returned = index === returnIndex
        if (!once) return `${prefix}${returned ? 'const result = ' : ''}${call};`
        const field = `__fmpOnce${name}_${index}`
        return `${returned ? 'let result; ' : ''}if (!this.${field}) { this.${field} = true; ${prefix}${returned ? 'result = ' : ''}${call}; }`
      }).join(' ')
      handlers.set(name, `function(event) { ${body}${returnIndex < 0 ? '' : ' return result;'} }`)
      const prefix = listeners.find(listener => listener.prefix.includes('catch'))?.prefix ?? first.prefix
      return [`${prefix}${event}="${name}"`, ...attrs]
    })
  }
}
