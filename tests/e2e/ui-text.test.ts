import { expect, it } from 'vitest'
import { verifyInlineUi } from '../helpers/inline-ui-project.js'

it('Text 在 Page 和 Component 中生成原生文本，并按项映射展示属性', async () => {
  await verifyInlineUi({
    className: 'fmp-ui-text',
    imports: "import { Text as UiText } from 'fuckmp/ui'\n",
    script: `const rows = [{ id: 1, title: '文本', type: 'info', size: 16, color: '#345678', select: true, clip: true }]
function invalidSize() { return 18 }
`,
    template: `<view>
  <ui-text v-for="row in rows" :key="row.id" :type="row.type" strong :size="row.size" :color="row.color" :selectable="row.select" :ellipsis="row.clip" class="copy" style="opacity: 0.9">{{row.title}}</ui-text>
  <UiText type="warning" size="20" color="#123456" :selectable="false"><template #default>固定文字</template></UiText>
  <UiText id="invalid" :size="invalidSize()" />
  <text id="native">原生文本</text>
</view>`,
    native: '<view><text v-for="row in rows" :key="row.id">{{row.title}}</text></view>'
  }, ({ wxml, wxss, path, warnings }) => {
    expect(warnings).toContainEqual(expect.objectContaining({
      file: expect.stringContaining(`/${path}.vue`), line: 10,
      message: expect.stringContaining('<UiText> 的 size')
    }))
    expect(wxml).toContain('<text wx:for="{{rows}}" wx:for-item="row"')
    expect(wxml).toContain('wx:key="id"')
    expect(wxml).toContain('user-select="{{row.select}}"')
    expect(wxml).toContain('fmp-ui-text fmp-ui-text-strong copy')
    expect(wxml).toContain("row.type === 'info'")
    expect(wxml).toContain('row.clip === true')
    expect(wxml).toContain('style="font-size:{{row.size}}px;color:{{row.color}}; opacity: 0.9"')
    expect(wxml).toContain('<text user-select="{{false}}" class="fmp-ui-text fmp-ui-text-warning" style="font-size:20px;color:#123456;">固定文字</text>')
    expect(wxml).toContain('<text id="invalid" class="fmp-ui-text">')
    expect(wxml).toContain('<text id="native">原生文本</text>')
    expect(wxss).toContain('text-overflow: ellipsis')
  })
})
