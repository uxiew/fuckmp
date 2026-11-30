<script setup>
import fmt from './scripts/grand.wxs'
const { amount } = defineProps<{ amount: number }>()
</script>

<wxs module="ui">
module.exports = { prop: function (value) { return value } }
</wxs>

<template fmp-mode="inline">
  <view class="grand" @tap="fmt.tap" @touchmove.stop="fmt.move" :change:prop="fmt.change" :prop="ui.prop(amount)">
    Grand {{ fmt.number(amount) }}
  </view>
</template>
