import { expect, it } from 'vitest'
import { verifyInlineUi } from '../helpers/inline-ui-project.js'

it('Divider 投影横向标题并裁掉静态竖向标题', async () => {
  await verifyInlineUi({
    className: 'fmp-ui-divider',
    imports: "import { Divider } from 'fuckmp/ui'\n",
    script: "const rows = [{ id: 1, title: '分区', vertical: false, dashed: true, placement: 'left' }]\n",
    template: `<view>
  <Divider v-for="row in rows" :key="row.id" :vertical="row.vertical" :dashed="row.dashed" :title-placement="row.placement"><text>{{row.title}}</text></Divider>
  <Divider vertical dashed>不可见</Divider>
  <Divider title-placement="right"><template #default><text>右侧</text></template></Divider>
  <Divider title-placement="middle" />
</view>`,
    native: '<view><view v-for="row in rows" :key="row.id"><text>{{row.title}}</text></view></view>'
  }, ({ wxml, wxss, path, warnings }) => {
    expect(warnings).toContainEqual(expect.objectContaining({
      file: expect.stringContaining(`/${path}.vue`), line: 10,
      message: expect.stringContaining('<Divider> 的 title-placement')
    }))
    expect(wxml).toContain('wx:for="{{rows}}"')
    expect(wxml).toContain('wx:key="id"')
    expect(wxml).toContain('row.vertical === true')
    expect(wxml).toContain('row.dashed === true')
    expect(wxml).toContain("row.placement === 'left'")
    expect(wxml).toContain('<view wx:if="{{!(row.vertical)}}" class="fmp-ui-divider-title"><text>{{row.title}}</text></view>')
    expect(wxml).toContain('class="fmp-ui-divider fmp-ui-divider-vertical fmp-ui-divider-dashed"')
    expect(wxml).toContain('class="fmp-ui-divider fmp-ui-divider-right"><view class="fmp-ui-divider-title"><text>右侧</text>')
    expect(wxml).not.toContain('不可见')
    expect(wxss).toContain('border-left-style: dashed')
  })
})
