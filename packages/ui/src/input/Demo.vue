<template>
  <view class="demo-page">
    <text class="demo-eyebrow">表单</text>
    <text class="demo-heading">Input 输入框</text>
    <view class="demo-card">
      <text class="demo-section-title">双向绑定</text>
      <NInput v-model:value="search" placeholder="输入关键词" clearable @clear="onClear" data-demo-source />
      <text class="demo-result">当前输入：{{ search }}</text>
      <text class="demo-result">清除次数：{{ clearCount }}</text>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import NInput from 'fuckmp-ui/input'

const search = ref('Vue 3')
const clearCount = ref(0)

function onClear() {
  clearCount.value += 1
}
</script>
