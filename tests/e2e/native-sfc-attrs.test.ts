import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { nativeAttrProperty } from '@/utils/native-attrs.js'
import { createWeChatInstance, dispatchWeChatEvent, flushWeChatWatchers, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'fmp-sfc-attrs-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function compile(sources: Record<string, string>) {
  const input = join(root, 'input')
  const output = join(root, 'output')
  await Promise.all(Object.entries(sources).map(async ([name, sfc]) => {
    const file = join(input, name + '.vue')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, sfc)
  }))
  const result = await new Vue3MiniprogramCompiler({ input, output, appId: 'touristappid' }).compile()
  expect(result.errors).toEqual([])
  return { result, output }
}

function wxsBindings(wxml: string, data: Record<string, unknown>) {
  const sandbox = createContext({ getRegExp: (source: string, flags?: string) => new RegExp(source, flags) })
  runInContext(`Array.prototype.constructor = 'Array'; Object.assign(this, ${JSON.stringify(data)});`, sandbox)
  for (const [, name, body] of wxml.matchAll(/<wxs module="([^"]+)">([\s\S]*?)<\/wxs>/g)) {
    sandbox.module = { exports: {} }
    runInContext(`(function(module) { ${body} })(module);`, sandbox)
    sandbox[name!] = sandbox.module.exports
  }
  const rendered = wxml.replace(/<wxs module="[^"]+">[\s\S]*?<\/wxs>/g, '')
    .replace(/\{\{([^{}]*?)}}/g, (_, expression: string) => String(runInContext(expression, sandbox) ?? ''))
  return rendered
}

it('compiles Button type unions and withDefaults, then normalizes computed class and style on native property updates', async () => {
  const { output } = await compile({
    'components/NButton': `
      <template>
        <button class="n-button" :class="[classes, { 'n-button--round': round }, ['quoted\\'name']]"
          :style="[base, { paddingLeft: padding, opacity: disabled ? 0.5 : 1, '--buttonToken': 2 }]">
          <slot name="icon" /><slot />
        </button>
      </template>
      <script setup lang="ts">
        import { computed } from 'vue'
        type Size = 'small' | 'medium' | 'large'
        interface ButtonProps { type?: 'default' | 'primary' | 'error'; size?: Size; round?: boolean; disabled?: boolean; loading?: boolean }
        const props = withDefaults(defineProps<ButtonProps>(), { type: 'default', size: 'medium', round: false, loading: false })
        const classes = computed(() => ({ 'n-button--primary': props.type === 'primary', 'n-button--loading': props.loading }))
        const round = computed(() => props.round)
        const disabled = computed(() => props.disabled)
        const base = computed(() => ['color: red; opacity: 0.25', { marginTop: 4, paddingLeft: 1, zIndex: 2 }])
        const padding = computed(() => props.size === 'small' ? 6 : 12)
      </script>`
  })
  const { options, wxml, js } = await loadWeChatRegistration(output, 'components/NButton', 'Component')
  expect(options.properties).toMatchObject({
    type: { type: expect.any(Function), value: 'default' },
    size: { type: expect.any(Function), value: 'medium' },
    round: { type: expect.any(Function), value: false },
    disabled: { type: expect.any(Function) },
    loading: { type: expect.any(Function), value: false }
  })
  expect(options.properties.type.type.name).toBe('String')
  expect(options.properties.size.type.name).toBe('String')
  expect(options.properties.disabled.type.name).toBe('Boolean')
  expect(js).not.toMatch(/defineProps|withDefaults|require\(['"]vue['"]\)/)
  expect(wxml).not.toMatch(/\{\{[^{}]*(?:&quot;|\\)|\bfor\s*\([^)]*\bin\b/)
  const button = createWeChatInstance(options, { disabled: false })
  runWeChatLifecycle(button, 'attached')
  await flushWeChatWatchers()
  expect(wxsBindings(wxml, button.data)).toContain('class="n-button quoted\'name"')
  expect(wxsBindings(wxml, button.data)).toContain('style="color: red;opacity: 1;margin-top: 4px;padding-left: 12px;z-index: 2;--buttonToken: 2;"')
  for (const [name, value] of Object.entries({ type: 'primary', size: 'small', round: true, disabled: true, loading: true })) {
    button.properties[name] = button.data[name] = value
    options.observers[name].call(button, value)
  }
  await flushWeChatWatchers()
  const rendered = wxsBindings(wxml, button.data)
  expect(rendered).toContain('class="n-button n-button--primary n-button--loading n-button--round quoted\'name"')
  expect(rendered).toContain('opacity: 0.5;')
  expect(rendered).toContain('padding-left: 6px;')
  expect(rendered).toContain('<slot name="icon"')
})

it('forwards scalar attrs, external classes, style and deduplicated listeners through single roots', async () => {
  const { output } = await compile({
    'pages/index/index': `
      <template><Wrapped class="outer" :style="{ backgroundColor: 'red', paddingLeft: 10 }" :title="title"
        aria-label="Confirm" :data-extra="object" @click="onTap" /><EmitsClick @click="onTap" /></template>
      <script setup>
        import Wrapped from '../../components/Wrapped.vue'
        import EmitsClick from '../../components/EmitsClick.vue'
        import { ref } from 'vue'
        const title = ref('page')
        const object = { deep: true }
        const seen = ref('')
        function onTap(event) { seen.value = event.type }
      </script>`,
    'components/Wrapped': `
      <template><RootButton class="middle" style="padding-left: 6px" /></template>
      <script setup>import RootButton from './RootButton.vue'</script>`,
    'components/RootButton': `
      <template><button class="inner" style="padding-left: 2px" title="fallback" @tap="ownTap">Button</button></template>
      <script setup>
        import { ref } from 'vue'
        const own = ref(0)
        function ownTap() { own.value++ }
      </script>`,
    'components/EmitsClick': `
      <template><button @tap="fire">Emit</button></template>
      <script setup>
        const emit = defineEmits(['click'])
        function fire() { emit('click', { type: 'declared' }) }
      </script>`
  })
  const page = await loadWeChatRegistration(output, 'pages/index/index', 'Page')
  const wrapper = await loadWeChatRegistration(output, 'components/Wrapped', 'Component')
  const leaf = await loadWeChatRegistration(output, 'components/RootButton', 'Component')
  expect(wrapper.options.externalClasses).toEqual(['fmp-attrs-class'])
  expect(leaf.options.externalClasses).toEqual(['fmp-attrs-class'])
  expect(wrapper.options.properties.fmpAttrsStyle.type.name).toBe('String')
  expect(page.wxml).toContain('fmp-attrs-class="outer"')
  expect(wrapper.wxml).toContain('fmp-attrs-class="middle fmp-attrs-class"')
  expect(leaf.wxml).toContain('class="inner fmp-attrs-class"')
  expect(wxsBindings(page.wxml, { title: 'page', object: { deep: true } })).toContain('fmp-attr-x646174612d6578747261=""')
  expect(leaf.wxml).toContain('aria-label="{{' + nativeAttrProperty('aria-label') + '}}"')
  const incoming = { [nativeAttrProperty('title')]: 'page', [nativeAttrProperty('aria-label')]: 'Confirm', [nativeAttrProperty('data-extra')]: null }
  expect(wxsBindings(wrapper.wxml, { ...incoming, fmpAttrsStyle: 'padding-left: 10px;' }))
    .toContain('fmp-attrs-style="padding-left: 6px;padding-left: 10px;"')
  expect(wxsBindings(leaf.wxml, { ...incoming, fmpAttrsStyle: 'padding-left: 6px;padding-left: 10px;' }))
    .toContain('title="page"')
  expect(page.wxml).toMatch(/<emits-click bind:click="_fmpUiEvent\d+"/)
  const parent = createWeChatInstance(page.options)
  const middle = createWeChatInstance(wrapper.options)
  const child = createWeChatInstance(leaf.options)
  runWeChatLifecycle(parent, 'onLoad')
  runWeChatLifecycle(middle, 'attached')
  runWeChatLifecycle(child, 'attached')
  dispatchWeChatEvent(child, leaf.wxml, 'button', 'tap')
  expect(child.data.own).toBe(1)
  expect(child.triggerEvent).toHaveBeenCalledTimes(1)
  const [event, detail] = child.triggerEvent.mock.calls[0]!
  dispatchWeChatEvent(middle, wrapper.wxml, 'root-button', event, detail)
  expect(middle.triggerEvent).toHaveBeenCalledTimes(1)
  expect(middle.triggerEvent).toHaveBeenCalledWith(event, detail)
  dispatchWeChatEvent(parent, page.wxml, 'wrapped', event, detail)
  expect(parent.data.seen).toBe('tap')
  dispatchWeChatEvent(parent, page.wxml, 'emits-click', 'click', { type: 'declared' })
  expect(parent.data.seen).toBe('declared')
})

it('honors inheritAttrs:false while providing static useAttrs reads and meaningful unsupported warnings', async () => {
  const { result, output } = await compile({
    'pages/index/index': `
      <template><OwnAttrs id="outer" class="outer" style="height: 5px" title="not forwarded" aria-label="label" @tap="tap" />
        <Fragment class="fragment" /></template>
      <script setup>
        import OwnAttrs from '../../components/OwnAttrs.vue'
        import Fragment from '../../components/Fragment.vue'
        function tap() {}
      </script>`,
    'components/OwnAttrs': `
      <template><view class="own" :data-id="attrs.id" :aria-label="attrs['aria-label']" :data-invalid="attrs[key]">{{ label }}</view></template>
      <script setup>
        import { computed, useAttrs as vueAttrs } from 'vue'
        defineOptions({ inheritAttrs: false })
        const attrs = vueAttrs()
        const key = 'id'
        const label = computed(() => attrs['aria-label'])
        function notSupported() { return Object.keys(attrs) }
      </script>`,
    'components/Fragment': '<template><view /><view /></template>'
  })
  const { options, wxml, js } = await loadWeChatRegistration(output, 'components/OwnAttrs', 'Component')
  const parent = await readFile(join(output, 'pages/index/index.wxml'), 'utf8')
  expect(parent).toContain('fmp-attr-x6964="outer"')
  expect(parent).not.toContain('not forwarded')
  expect(parent).not.toContain('height: 5px')
  expect(parent).not.toContain('fmp-attrs-class')
  expect(parent).not.toContain('bind:tap=')
  expect(wxml).toContain('class="own"')
  expect(wxml).toContain('data-id="{{' + nativeAttrProperty('id') + '}}"')
  expect(wxml).toContain('data-invalid="{{null}}"')
  expect(js).not.toContain('defineOptions 降级')
  expect(options.externalClasses).toBeUndefined()
  const child = createWeChatInstance(options, { [nativeAttrProperty('aria-label')]: 'Own label' })
  runWeChatLifecycle(child, 'attached')
  await flushWeChatWatchers()
  expect(child.data.label).toBe('Own label')
  expect(result.warnings.map(warning => warning.message)).toEqual(expect.arrayContaining([
    expect.stringContaining('useAttrs 仅支持静态'),
    expect.stringContaining('动态键或 attrs 对象'),
    expect.stringContaining('<fragment> 没有可确定的单根')
  ]))
})
