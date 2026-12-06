import { expect, it } from 'vitest'
import { dispatchWeChatEvent, flushWeChatWatchers } from '../helpers/native-wechat.js'
import { withUiForm } from '../helpers/ui-form.js'

it.each(['Page', 'Component'] as const)('%s：单行输入框写回循环项和分发原生事件', async register => {
  await withUiForm(register, `
import { ref } from 'vue'
import { Input as FormInput } from 'fuckmp/ui'
const rows = ref([{ text: '甲' }, { text: '乙' }])
const observed = ref('')
const placeholder = ref('输入')
function update(value) { observed.value += value }
function native(event) { observed.value += event.type }
function label(value) { observed.value += value }
function invalid() { return 1 }
`, `<view>
  <FormInput id="row" v-for="(row, i) in rows" v-model.trim="row.text" type="text"
    :placeholder="placeholder" maxlength="12" password :disabled="false"
    @update:modelValue="update" @input="label('input')" @confirm="native" @focus="native" @blur="native" />
  <FormInput id="plain" model-value="初始" :maxlength="invalid()" @update:modelValue="update" />
</view>
  `, async ({ instance, setData, wxml, warnings, path }) => {
    expect(wxml).toContain('<input wx:for="{{rows}}" wx:for-item="row" wx:for-index="i"')
    for (const attr of ['value="{{_fmpTrim_1 && _fmpTrim_1.trimmed === row.text && _fmpTrim_1.k0 === i ? _fmpTrim_1.raw : row.text}}"', 'data-fmp-model-i0="{{i}}"', 'type="text"',
      'placeholder="{{placeholder}}"', 'maxlength="12"', 'password="{{true}}"', 'disabled="{{false}}"', 'value="初始"']) {
      expect(wxml).toContain(attr)
    }
    expect(wxml).not.toContain('bind:update:modelValue')
    expect(wxml.match(/(?:bind|catch):?input=/g)).toHaveLength(2)
    expect(warnings).toContainEqual(expect.objectContaining({ file: path, line: 17, message: expect.stringContaining(' 的 maxlength') }))
    dispatchWeChatEvent(instance, wxml, '#row', 'input', { value: ' 新值 ' }, { i: 1 })
    for (const event of ['confirm', 'focus', 'blur']) dispatchWeChatEvent(instance, wxml, '#row', event)
    dispatchWeChatEvent(instance, wxml, '#plain', 'input', { value: '单向' })
    await flushWeChatWatchers()
    expect(instance.data).toMatchObject({ rows: [{ text: '甲' }, { text: '新值' }], observed: ' 新值 inputconfirmfocusblur单向' })
    expect(instance.viewData).toEqual(instance.data)
    expect(setData.mock.lastCall?.[0]).toMatchObject({ 'rows[1].text': '新值' })
  })
})
