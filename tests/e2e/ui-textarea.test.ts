import { expect, it } from 'vitest'
import { dispatchWeChatEvent, flushWeChatWatchers } from '../helpers/native-wechat.js'
import { withUiForm } from '../helpers/ui-form.js'

it.each(['Page', 'Component'] as const)('%s：多行输入框维持原生输入和确认事件', async register => {
  await withUiForm(register, `
import { ref } from 'vue'
import { Textarea } from 'fuckmp/ui'
const notes = ref('初始')
const observed = ref('')
const disabled = ref(false)
function update(value) { observed.value += value }
function native(event) { observed.value += event.type }
`, `<view>
  <Textarea id="notes" v-model="notes" model-value="被模型覆盖" type="text" placeholder="多行"
    maxlength="-1" :disabled="disabled" @update:modelValue="update($event)"
    @input="native" @confirm="native" @focus="native" @blur="native" />
  <Textarea id="bad" type="number" password />
</view>
  `, async ({ instance, wxml, warnings, path }) => {
    expect(wxml).toMatch(/<textarea[^>]*id="notes"/)
    for (const attr of ['value="{{notes}}"', 'placeholder="多行"', 'maxlength="-1"', 'disabled="{{disabled}}"']) expect(wxml).toContain(attr)
    expect(wxml).not.toMatch(/被模型覆盖|\btype=|\bpassword=/)
    expect(warnings).toEqual(expect.arrayContaining(['type', 'password'].map(prop =>
      expect.objectContaining({ file: path, line: 15, message: expect.stringContaining(' 的 ' + prop) }))))
    dispatchWeChatEvent(instance, wxml, '#notes', 'input', { value: '甲\n乙' })
    for (const event of ['confirm', 'focus', 'blur']) dispatchWeChatEvent(instance, wxml, '#notes', event)
    await flushWeChatWatchers()
    expect(instance.data).toMatchObject({ notes: '甲\n乙', observed: '甲\n乙inputconfirmfocusblur' })
    expect(instance.viewData).toEqual(instance.data)
  })
})
