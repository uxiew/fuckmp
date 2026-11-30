import { expect, it } from 'vitest'
import { withUiForm } from '../helpers/ui-form.js'

it.each(['Page', 'Component'] as const)('%s：复选项映射原生值和布尔属性', async register => {
  await withUiForm(register, `
import { ref } from 'vue'
import { Checkbox } from 'fuckmp/ui'
const selected = ref(true)
function pick() { return '坏值' }
`, `<view>
  <Checkbox id="option" value="甲" :checked="selected" :disabled="false" color="#448800" />
  <Checkbox id="bad" checked :value="pick()" />
</view>
  `, ({ wxml, warnings, path }) => {
    expect(wxml).toMatch(/<checkbox[^>]*id="option"/)
    for (const attr of ['value="甲"', 'checked="{{selected}}"', 'disabled="{{false}}"', 'color="#448800"', 'checked="{{true}}"']) expect(wxml).toContain(attr)
    expect(wxml).not.toContain('pick()')
    expect(warnings).toContainEqual(expect.objectContaining({ file: path, line: 10, message: expect.stringContaining(' 的 value') }))
  })
})
