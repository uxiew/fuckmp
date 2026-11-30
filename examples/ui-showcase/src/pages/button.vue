<template>
  <view class="demo-page">
    <text class="demo-eyebrow">基础</text>
    <text class="demo-heading">Button 按钮</text>
    <view class="demo-card">
      <text class="demo-section-title">主按钮与状态</text>
      <NSpace :size="10" :vertical="true">
        <NButton type="primary" :round="true" @click="onClick">
          <template #icon><text>＋ </text></template>添加
        </NButton>
        <NButton size="small" :disabled="true">不可点击</NButton>
        <NButton :loading="true">处理中</NButton>
      </NSpace>
      <text class="demo-result">点击次数：{{ clicks }}</text>
    </view>
    <view class="demo-card"><text class="demo-code" selectable>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import NButton from 'fuckmp-ui/button'
import NSpace from 'fuckmp-ui/space'

const clicks = ref(0)
const snippet = '<NButton type="primary" :round="true" @click="onClick">添加</NButton>'
function onClick() {
  clicks.value++
}
</script>
