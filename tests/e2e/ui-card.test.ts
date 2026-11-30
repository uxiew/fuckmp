import { expect, it } from 'vitest'
import { runInNewContext } from 'node:vm'
import { verifyInlineUi } from '../helpers/inline-ui-project.js'

it('Card 分派静态插槽，将 title 作无 header 插槽时的纯文本回退', async () => {
  await verifyInlineUi({
    className: 'fmp-ui-card',
    literalWxs: true,
    imports: "import { Card } from 'fuckmp/ui'\n",
    script: "const rows = [{ id: 1, heading: '标题', body: '内容', size: 'large', bordered: false }]\n",
    template: `<view>
  <Card v-for="row in rows" :key="row.id" :title="row.heading" :size="row.size" :bordered="row.bordered">
    <text>{{row.body}}</text><template #footer><text>{{row.id}}</text></template>
  </Card>
  <Card title="不应出现" size="small"><template #header><text>插槽标题</text></template><template #default><text>主体</text></template></Card>
  <Card title="&lt;文本&gt; &amp; {{字面量}}" />
  <text>静态 &lt;b&gt; &#123;&#123;x&#125;&#125;</text>
  <Card><template #unexpected>不支持的插槽</template></Card>
</view>`,
    native: '<view><view v-for="row in rows" :key="row.id"><text>{{row.body}}</text><text>{{row.id}}</text></view></view>'
  }, ({ wxml, wxss, path, warnings }) => {
    expect(warnings).toContainEqual(expect.objectContaining({
      file: expect.stringContaining(`/${path}.vue`), line: 13,
      message: expect.stringContaining('只支持已声明的静态具名插槽')
    }))
    expect(wxml).toContain('wx:for="{{rows}}"')
    expect(wxml).toContain('wx:key="id"')
    expect(wxml).toContain('row.bordered === true')
    expect(wxml).toContain("row.size === 'large'")
    expect(wxml).toContain('<view wx:if="{{row.heading}}" class="fmp-ui-card-header">{{row.heading}}</view>')
    expect(wxml).toContain('<view class="fmp-ui-card-body"><text>{{row.body}}</text></view><view class="fmp-ui-card-footer"><text>{{row.id}}</text></view>')
    expect(wxml).toContain('class="fmp-ui-card fmp-ui-card-bordered fmp-ui-card-small"><view class="fmp-ui-card-header"><text>插槽标题</text></view><view class="fmp-ui-card-body"><text>主体</text></view>')
    const module = { exports: {} }
    const wxs = wxml.match(/<wxs module="fmpWxmlLiterals">([\s\S]*?)<\/wxs>/)!
    expect(wxs[1]).not.toContain('\\')
    runInNewContext(wxs[1]!, { module })
    expect(module.exports).toMatchObject({ s0: '<文本> & {{字面量}}', s1: '静态 <b> {{x}}' })
    expect(wxml).toContain('<view class="fmp-ui-card-header">{{fmpWxmlLiterals.s0}}</view>')
    expect(wxml).toContain('<text>{{fmpWxmlLiterals.s1}}</text>')
    expect(wxml).not.toMatch(/不应出现|不支持的插槽/)
    expect(wxss).toContain('.fmp-ui-card-large { padding: 40rpx; }')
  })
})
