import { expect, it } from 'vitest'
import { dispatchWeChatEvent, flushWeChatWatchers } from '../helpers/native-wechat.js'
import { withUiForm } from '../helpers/ui-form.js'

it.each(['Page', 'Component'] as const)('%s：开关以布尔值写回模型', async register => {
  await withUiForm(register, `
import { ref } from 'vue'
import { Switch } from 'fuckmp/ui'
const enabled = ref(false)
const observed = ref(false)
const color = ref('#ff0000')
function update(value) { observed.value = value }
function getColor() { return color.value }
`, `<view>
  <Switch id="model" v-model="enabled" :color="color" @update:modelValue="update" />
  <Switch id="prop" :model-value="false" :color="getColor()" disabled />
</view>
  `, async ({ instance, wxml, warnings, path }) => {
    expect(wxml).toMatch(/<switch[^>]*id="model"/)
    for (const attr of ['checked="{{enabled}}"', 'color="{{color}}"', 'disabled="{{true}}"', 'checked="{{false}}"']) expect(wxml).toContain(attr)
    expect(warnings).toContainEqual(expect.objectContaining({ file: path, line: 13, message: expect.stringContaining(' 的 color') }))
    for (const value of [true, false]) {
      dispatchWeChatEvent(instance, wxml, '#model', 'change', { value })
      await flushWeChatWatchers()
      expect(instance.data).toMatchObject({ enabled: value, observed: value })
      expect(instance.viewData).toEqual(instance.data)
    }
  })
})
