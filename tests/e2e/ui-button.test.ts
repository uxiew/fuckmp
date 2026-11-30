import { expect, it } from 'vitest'
import { dispatchWeChatEvent, flushWeChatWatchers } from '../helpers/native-wechat.js'
import { withUiForm } from '../helpers/ui-form.js'

it.each(['Page', 'Component'] as const)('%s：按钮映射原生属性并保留默认内容和点击事件', async register => {
  await withUiForm(register, `
import { ref } from 'vue'
import { Button as FormButton } from 'fuckmp/ui'
const busy = ref(true)
const taps = ref(0)
function tap() { taps.value++ }
function click() { taps.value += 2 }
function pick() { return 'warn' }
`, `<view>
  <form-button id="save" class="custom" type="primary" size="mini" :disabled="false" :loading="busy"
    block open-type="share" form-type="submit" @tap="tap" @click.stop="click">保存</form-button>
  <FormButton id="bad" size="huge" :type="pick()" />
</view>
  `, async ({ instance, wxml, wxss, warnings, path }) => {
    expect(wxml).toMatch(/<button[^>]*id="save"/)
    for (const attr of ['type="primary"', 'size="mini"', 'disabled="{{false}}"', 'loading="{{busy}}"',
      'open-type="share"', 'form-type="submit"', 'class="fmp-ui-button-block custom"']) expect(wxml).toContain(attr)
    expect(wxml).toContain('>保存</button>')
    expect(wxml.match(/(?:bind|catch):tap=/g)).toHaveLength(1)
    expect(wxml).toContain('catch:tap=')
    expect(wxss.match(/\.fmp-ui-button-block\s*\{/g)).toHaveLength(1)
    expect(warnings).toEqual(expect.arrayContaining(['size', 'type'].map(prop =>
      expect.objectContaining({ file: path, line: 14, message: expect.stringContaining(' 的 ' + prop) }))))
    dispatchWeChatEvent(instance, wxml, '#save', 'tap')
    await flushWeChatWatchers()
    expect(instance.viewData.taps).toBe(3)
  })
})
