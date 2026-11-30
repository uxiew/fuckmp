<template>
  <view class="demo-page">
    <text class="demo-eyebrow">表单</text>
    <text class="demo-heading">Input 输入框</text>
    <view class="demo-card">
      <text class="demo-section-title">双向绑定</text>
      <NInput v-model:value="search" placeholder="输入关键词" />
      <text class="demo-result">当前输入：{{ search }}</text>
    </view>
    <view class="demo-card"><text class="demo-code" selectable>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import NInput from 'fuckmp-ui/input'

const search = ref('')
const snippet = '<NInput v-model:value="search" placeholder="输入关键词" />'
</script>
