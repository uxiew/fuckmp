import { parse } from 'node-html-parser'
import { expect, it } from 'vitest'
import { verifyInlineUi } from '../helpers/inline-ui-project.js'
import { createWeChatInstance, dispatchWeChatEvent, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'
import { readWxsModules } from '../helpers/ui-form.js'

it('Cell 用原生 navigator 导航，禁用时只渲染内容，不绑定 tap', async () => {
  await verifyInlineUi({
    className: 'fmp-ui-cell-content',
    literalWxs: true,
    imports: "import { Cell } from 'fuckmp/ui'\n",
    script: `import { ref } from 'vue'
const rows = [{ id: 1, title: '条目', description: '详情', url: '/pages/detail', openType: 'redirect', bordered: true, disabled: false }]
const last = ref('')
function select(id) { last.value = id }
function getUrl() { return '/not-supported' }
`,
    template: `<view>
  <Cell v-for="row in rows" :key="row.id" :title="row.title" :description="row.description" :bordered="row.bordered" :url="row.url" :open-type="row.openType" :disabled="row.disabled" @tap="select(row.id)">
    <template #leading><text>前置</text></template><text>{{row.title}}</text><template #trailing><text>后置</text></template>
  </Cell>
  <Cell id="link" title="链接" description="说明" url="/pages/detail?a=1&amp;b=2" open-type="redirect" @tap="select('link')" />
  <Cell id="disabled" disabled url="/pages/ignored" :bordered="false" @tap="select('disabled')"><text>不可用</text></Cell>
  <Cell id="fallback" :url="getUrl()" @tap="select('fallback')" />
</view>`,
    native: `<view>
  <view v-for="row in rows" :key="row.id" @tap="select(row.id)"><text>{{row.title}}</text></view>
  <navigator url="/pages/detail" @tap="select('link')" />
  <view />
  <view @tap="select('fallback')" />
</view>`
  }, async ({ wxml, path, output, register, warnings }) => {
    expect(warnings).toContainEqual(expect.objectContaining({
      file: expect.stringContaining(`/${path}.vue`), line: 16,
      message: expect.stringContaining('<Cell> 的 url')
    }))
    expect(wxml).toContain('wx:for="{{rows}}"')
    expect(wxml).toContain('wx:key="id"')
    expect(wxml).toContain('row.bordered === true')
    expect(wxml).toContain('<block wx:if="{{!(row.disabled)}}">')
    expect(wxml).toContain('<navigator wx:if="{{row.url}}" url="{{row.url}}" open-type="{{row.openType}}" class="fmp-ui-cell-content" bind:tap="select" data-arg0="{{row.id}}"')
    expect(wxml).toContain('<view wx:if="{{!(row.url)}}" class="fmp-ui-cell-content" bind:tap="select"')
    expect(wxml).toMatch(/<template name="fmpUiSlot\d+_0"><text>前置<\/text><\/template>/)
    expect(wxml).toMatch(/<view class="fmp-ui-cell-leading"><template is="fmpUiSlot\d+_0" \/><\/view>/)
    expect(wxml).toContain('class="fmp-ui-cell-title">{{row.title}}</view>')
    expect(wxml).toContain('class="fmp-ui-cell-description">{{row.description}}</view>')
    expect(wxml).toMatch(/<template name="fmpUiSlot\d+_2"><text>后置<\/text><\/template>/)
    expect(wxml).toMatch(/<view class="fmp-ui-cell-trailing"><template is="fmpUiSlot\d+_2" \/><\/view>/)
    expect(wxml.match(/<text>{{row.title}}<\/text>/g)).toHaveLength(1)
    expect(wxml).toMatch(/<template is="fmpUiSlot\d+_\d+" data="{{row: row}}"/)
    const dom = parse(wxml)
    const navigator = dom.querySelector('#link navigator')
    expect(navigator?.getAttribute('url')).toBe('{{fmpWxmlLiterals.s0}}')
    expect(readWxsModules(wxml).fmpWxmlLiterals?.s0).toBe('/pages/detail?a=1&b=2')
    expect(navigator?.getAttribute('open-type')).toBe('redirect')
    const disabled = dom.querySelector('#disabled')
    expect(disabled?.getAttribute('class')).toBe('fmp-ui-cell fmp-ui-cell-disabled')
    expect(disabled?.innerHTML).not.toMatch(/navigator|bind:tap/)
    expect(disabled?.textContent).toBe('不可用')
    const { options } = await loadWeChatRegistration(output, path, register)
    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, register === 'Page' ? 'onLoad' : 'attached')
    dispatchWeChatEvent(instance, wxml, '#link navigator', 'tap')
    expect(instance.data.last).toBe('link')
    dispatchWeChatEvent(instance, wxml, '#fallback .fmp-ui-cell-content', 'tap')
    expect(instance.data.last).toBe('fallback')
  })
})
