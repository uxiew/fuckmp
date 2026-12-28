<template>
  <view class="demo-page">
    <text class="demo-eyebrow">反馈</text>
    <text class="demo-heading">Progress 进度条</text>
    <view class="demo-card">
      <text class="demo-section-title">线形进度</text>
      <NSpace :vertical="true">
        <NProgress :percentage="percentage" data-demo-source />
        <NProgress status="info" :percentage="percentage" />
        <NProgress status="success" :percentage="percentage" />
        <NProgress status="warning" :percentage="percentage" />
        <NProgress status="error" :percentage="percentage" :show-indicator="false" />
      </NSpace>
      <NSpace style="margin-top: 12px">
        <NButton size="small" @click="minus">Minus 10%</NButton>
        <NButton size="small" type="primary" @click="add">Add 10%</NButton>
      </NSpace>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import NProgress from 'fuckmp-ui/progress'
import NButton from 'fuckmp-ui/button'
import NSpace from 'fuckmp-ui/space'

const percentage = ref(40)
function add() { percentage.value = Math.min(100, percentage.value + 10) }
function minus() { percentage.value = Math.max(0, percentage.value - 10) }
</script>
