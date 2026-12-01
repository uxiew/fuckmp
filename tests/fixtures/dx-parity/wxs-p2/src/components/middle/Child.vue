<script setup>
import Grand from '../deep/Grand.vue'
const { amount } = defineProps<{ amount: number }>()
</script>

<wxs module="fmt">
var dep = require('./double.wxs')
module.exports = dep
</wxs>

<template fmp-mode="inline">
  <view>
    <view>Child {{ fmt.number(amount) }}</view>
    <Grand :amount="amount" />
  </view>
</template>
