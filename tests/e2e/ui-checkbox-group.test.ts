import { expect, it } from 'vitest'
import { dispatchWeChatEvent, flushWeChatWatchers } from '../helpers/native-wechat.js'
import { readGroupChecked, withUiForm } from '../helpers/ui-form.js'

it.each(['Page', 'Component'] as const)('%s：复选组以字符串数组写回模型', async register => {
  await withUiForm(register, `
import { computed, ref } from 'vue'
import { Checkbox, CheckboxGroup } from 'fuckmp/ui'
const selected = ref(['乙'])
const checked = computed(() => selected.value.includes('甲'))
const emitted = ref([])
const native = ref('')
function update(value) { emitted.value = value }
function change(event) { native.value = event.type }
function pick() { selected.value = ['甲']; return selected.value }
`, `<view>
  <CheckboxGroup id="model" v-model="selected" @change="change" @update:model-value="update">
    <Checkbox id="a" value="甲" />
    <Checkbox id="b" value="乙" />
  </CheckboxGroup>
  <CheckboxGroup id="prop" :model-value="['甲', '乙']" />
  <CheckboxGroup id="bad" :model-value="pick()" />
</view>
  `, async ({ instance, wxml, warnings, path }) => {
    expect(wxml).toMatch(/<checkbox-group[^>]*id="model"/)
    expect(wxml).toMatch(/<checkbox[^>]*value="甲"/)
    expect(wxml).toContain('value="{{selected}}"')
    expect(wxml).toMatch(/\.contains\(__fmpUiSelected\d+\.value, '甲'\)/)
    expect(wxml).toContain('wx:key="key"')
    expect(wxml).toContain('value="{{[&quot;甲&quot;,&quot;乙&quot;]}}"')
    expect(wxml.match(/(?:bind|catch):?change=/g)).toHaveLength(1)
    expect(warnings).toContainEqual(expect.objectContaining({ file: path, line: 19, message: expect.stringContaining(' 的 model-value') }))
    expect(readGroupChecked(wxml, instance.viewData, '#a')).toBe(false)
    expect(readGroupChecked(wxml, instance.viewData, '#b')).toBe(true)
    instance.pick()
    await flushWeChatWatchers()
    expect(readGroupChecked(wxml, instance.viewData, '#a')).toBe(true)
    expect(readGroupChecked(wxml, instance.viewData, '#b')).toBe(false)
    const value = ['甲', '乙']
    dispatchWeChatEvent(instance, wxml, '#model', 'change', { value })
    await flushWeChatWatchers()
    expect(instance.data).toMatchObject({ selected: value, emitted: value, native: 'change' })
    expect(instance.viewData.checked).toBe(true)
    expect(readGroupChecked(wxml, instance.viewData, '#b')).toBe(true)
    expect(instance.viewData).toEqual(instance.data)
  }, { checkboxWxs: true })
})
