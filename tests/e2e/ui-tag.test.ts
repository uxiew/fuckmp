import { expect, it } from 'vitest'
import { verifyInlineUi } from '../helpers/inline-ui-project.js'
import { createWeChatInstance, dispatchWeChatEvent, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'

it('Tag 只在关闭控件绑定 close，由调用方决定是否移除标签', async () => {
  await verifyInlineUi({
    className: 'fmp-ui-tag',
    imports: "import { Tag } from 'fuckmp/ui'\n",
    script: `import { ref } from 'vue'
const rows = [{ type: 'success', size: 'small', round: false, bordered: true, closable: true }]
const visible = ref(true)
const closeCount = ref(0)
function close() {
  closeCount.value++
  if (closeCount.value === 2) visible.value = false
}
`,
    template: `<view>
  <Tag v-if="visible" closable round :bordered="false" size="large" type="warning" @close.stop="close"><template #default><text>可关闭</text></template></Tag>
  <Tag v-for="row in rows" :type="row.type" :size="row.size" :round="row.round" :bordered="row.bordered" :closable="row.closable" @close="close"><text>{{row.type}}</text></Tag>
  <Tag id="persistent" size="huge" @close="close">常驻</Tag>
</view>`,
    native: `<view>
  <view v-if="visible"><text>可关闭</text><view @tap.stop="close" /></view>
  <view v-for="row in rows"><text>{{row.type}}</text><view v-if="row.closable" @tap="close" /></view>
  <view>常驻</view>
</view>`
  }, async ({ wxml, output, path, register, warnings }) => {
    expect(warnings).toContainEqual(expect.objectContaining({
      file: expect.stringContaining(`/${path}.vue`), line: 16,
      message: expect.stringContaining('<Tag> 的 size')
    }))
    expect(wxml).toContain('wx:if="{{visible}}" class="fmp-ui-tag fmp-ui-tag-warning fmp-ui-tag-large fmp-ui-tag-round fmp-ui-tag-borderless"')
    expect(wxml).toContain('wx:for="{{rows}}"')
    expect(wxml).toContain("row.type === 'success'")
    expect(wxml).toContain("row.size === 'small'")
    expect(wxml).toContain('row.round === true')
    expect(wxml).toContain('row.bordered === false')
    expect(wxml).toMatch(/<view wx:if="{{row.closable}}"[^>]*class="fmp-ui-tag-close" bind:tap="close"/)
    expect(wxml).toContain('<view id="persistent" class="fmp-ui-tag fmp-ui-tag-default fmp-ui-tag-medium">常驻</view>')
    expect(wxml).not.toContain('bind:close')
    const { options } = await loadWeChatRegistration(output, path, register)
    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, register === 'Page' ? 'onLoad' : 'attached')
    dispatchWeChatEvent(instance, wxml, '.fmp-ui-tag-close', 'tap')
    expect(instance.data.closeCount).toBe(1)
    expect(instance.data.visible).toBe(true)
    dispatchWeChatEvent(instance, wxml, '.fmp-ui-tag-close', 'tap')
    expect(instance.data.closeCount).toBe(2)
    expect(instance.data.visible).toBe(false)
  })
})
