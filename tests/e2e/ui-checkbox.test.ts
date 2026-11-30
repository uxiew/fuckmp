import { expect, it } from 'vitest'
import { withUiForm } from '../helpers/ui-form.js'

it.each(['Page', 'Component'] as const)('%s：复选项映射原生值和布尔属性', async register => {
  await withUiForm(register, `
import { ref } from 'vue'
import { Button, Checkbox } from 'fuckmp/ui'
const selected = ref(true)
function pick() { return '坏值' }
`, `<view>
  <Checkbox id="option" value="甲" :checked="selected" :disabled="false" color="#448800">标签甲</Checkbox>
  <Checkbox id="bad" checked :value="pick()" />
  <Button>库按钮</Button><button open-type="getUserInfo" type="primary" bindgetuserinfo="onInfo">原生按钮</button>
  <checkbox value="n">原生复选项</checkbox>
</view>
  `, ({ wxml, warnings, path }) => {
    expect(wxml).toMatch(/<checkbox[^>]*id="option"/)
    for (const attr of ['value="甲"', 'checked="{{selected}}"', 'disabled="{{false}}"', 'color="#448800"', 'checked="{{true}}"']) expect(wxml).toContain(attr)
    expect(wxml).not.toContain('pick()')
    expect(wxml).toContain('>标签甲</checkbox>')
    expect(wxml).toContain('<button open-type="getUserInfo" type="primary" bindgetuserinfo="onInfo">原生按钮</button>')
    expect(wxml).toContain('<checkbox value="n">原生复选项</checkbox>')
    expect(warnings).toContainEqual(expect.objectContaining({ file: path, line: 10, message: expect.stringContaining(' 的 value') }))
  })
})
