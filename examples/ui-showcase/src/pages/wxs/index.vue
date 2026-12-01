<template>
  <view class="demo-page">
    <text class="demo-eyebrow">编译器示例</text>
    <text class="demo-heading">WXS 视图层交互</text>
    <view class="demo-card">
      <text class="demo-section-title">金额格式化和两层内联</text>
      <text>页面：{{ fmt.amount(cents) }}</text>
      <WxsSummary :cents="cents" />
      <text class="demo-copy">点按或拖动明细区域；也可以修改金额查看 change:prop 回报。</text>
      <button @tap="addYuan">金额加 ¥1</button>
      <text class="demo-result">点按：{{ tapStatus }}</text>
      <text class="demo-result">金额变化：{{ changeStatus }}</text>
    </view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import WxsSummary from '../../components/wxs/Summary.vue'
import fmt from '../../components/wxs/format.wxs'

const cents = ref(1234)
const tapStatus = ref('未点按')
const changeStatus = ref('等待修改')

function addYuan() {
  cents.value += 100
}

function onWxsTap() {
  tapStatus.value = 'WXS 已通知页面'
}

function onWxsChange(change: string) {
  changeStatus.value = change
}
</script>
