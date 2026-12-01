<template fmp-mode="inline">
  <view class="wxs-detail" @tap="fmt.tap" @touchmove.stop="fmt.move"
    :change:prop="fmt.change" :prop="cents">
    内联明细：{{ fmt.amount(cents) }}（点按或拖动）
  </view>
</template>

<script setup lang="ts">
import fmt from './detail.wxs'
const { cents } = defineProps<{ cents: number }>()
</script>

<style scoped>
.wxs-detail {
  padding: 12px;
  margin-top: 10px;
  border-radius: 8px;
  background: #eef3ff;
}
</style>
