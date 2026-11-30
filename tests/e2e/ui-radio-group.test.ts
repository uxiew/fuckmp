import { expect, it } from 'vitest'
import { dispatchWeChatEvent, flushWeChatWatchers } from '../helpers/native-wechat.js'
import { readGroupChecked, withUiForm } from '../helpers/ui-form.js'

it.each(['Page', 'Component'] as const)('%s：单选组以字符串写回模型', async register => {
  await withUiForm(register, `
import { computed, ref } from 'vue'
import { Radio, RadioGroup } from 'fuckmp/ui'
const selected = ref('乙')
const checked = computed(() => selected.value === '甲')
const emitted = ref('')
const native = ref('')
function update(value) { emitted.value = value }
function change(event) { native.value = event.type }
function pick() { selected.value = '甲'; return selected.value }
`, `<view>
  <RadioGroup id="model" v-model="selected" @change="change" @update:modelValue="update">
    <Radio id="a" value="甲" />
    <Radio id="b" value="乙" />
  </RadioGroup>
  <RadioGroup id="prop" model-value="甲" />
  <RadioGroup id="bad" :model-value="pick()" />
</view>
  `, async ({ instance, wxml, warnings, path }) => {
    expect(wxml).toMatch(/<radio-group[^>]*id="model"/)
    expect(wxml).toMatch(/<radio[^>]*value="甲"/)
    expect(wxml).toContain('value="{{selected}}"')
    expect(wxml).toContain('value="甲"')
    expect(wxml).toMatch(/checked="{{__fmpUiSelected\d+\.value === '甲'}}"/)
    expect(wxml.match(/(?:bind|catch):?change=/g)).toHaveLength(1)
    expect(warnings).toContainEqual(expect.objectContaining({ file: path, line: 19, message: expect.stringContaining(' 的 model-value') }))
    expect(readGroupChecked(wxml, instance.viewData, '#a')).toBe(false)
    expect(readGroupChecked(wxml, instance.viewData, '#b')).toBe(true)
    instance.pick()
    await flushWeChatWatchers()
    expect(readGroupChecked(wxml, instance.viewData, '#a')).toBe(true)
    expect(readGroupChecked(wxml, instance.viewData, '#b')).toBe(false)
    const value = '甲'
    dispatchWeChatEvent(instance, wxml, '#model', 'change', { value })
    await flushWeChatWatchers()
    expect(instance.data).toMatchObject({ selected: value, emitted: value, native: 'change' })
    expect(instance.viewData.checked).toBe(true)
    expect(instance.viewData).toEqual(instance.data)
  })
})
