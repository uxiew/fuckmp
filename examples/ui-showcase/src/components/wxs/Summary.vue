<template fmp-mode="inline">
  <view>
    <view>内联小计：{{ fmt.amount(cents) }}</view>
    <WxsDetail :cents="cents" />
  </view>
</template>

<script setup lang="ts">
import WxsDetail from './Detail.vue'
const { cents } = defineProps<{ cents: number }>()
</script>

<wxs module="fmt">
module.exports = require('./format.wxs');
</wxs>
