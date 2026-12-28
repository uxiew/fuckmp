<template>
  <view class="demo-page">
    <text class="demo-eyebrow">表单</text>
    <text class="demo-heading">Radio 单选框</text>
    <view class="demo-card">
      <text class="demo-section-title">独立使用</text>
      <NRadio v-model:checked="checked" label="已选择" data-demo-source />
      <text class="demo-result">已勾选：{{ checked ? '是' : '否' }}</text>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import NRadio from 'fuckmp-ui/radio'

const checked = ref(false)
</script>
