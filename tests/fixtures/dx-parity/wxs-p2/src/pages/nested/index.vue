<script setup>
import { ref } from 'vue'
import Child from '../../components/middle/Child.vue'

const fmt_2 = ref('Waiting for WXS')
function onWxsTap() {
  fmt_2.value = 'WXS called the page'
}
</script>

<wxs module="fmt">
module.exports = require('../../utils/page.wxs')
</wxs>

<template>
  <view>
    <view>Page {{ fmt.number(12) }}</view>
    <Child :amount="12" />
    <view>{{ fmt_2 }}</view>
  </view>
</template>
