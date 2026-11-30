<script lang="wxs" module="sm">
module.exports = { triple: function (n) { return n * 3 } }
</script>

<script setup>
import fmt from '@/utils/fmt.wxs'
const price = 12
</script>

<wxs module="blk">
module.exports = { twice: function (n) { return n < 20 ? n * 2 : n } }
</wxs>

<template>
  <wxs src="../utils/fmt.wxs" module="external" />
  <wxs module="local">
  module.exports = { label: function (n) { return 'item ' + n } }
  </wxs>
  <view>
    <text id="import">{{ fmt.money(price) }}</text>
    <text id="block">{{ blk.twice(price) }}</text>
    <text id="script">{{ sm.triple(price) }}</text>
    <text id="external">{{ external.money(price) }}</text>
    <text id="local">{{ local.label(price) }}</text>
  </view>
</template>
