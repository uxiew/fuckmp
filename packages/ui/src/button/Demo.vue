<template>
  <view class="demo-page">
    <text class="demo-eyebrow">基础</text>
    <text class="demo-heading">Button 按钮</text>
    <view class="demo-card">
      <text class="demo-section-title">主按钮与状态</text>
      <NSpace :size="10" :vertical="true">
        <NButton type="primary" round @click="onClick" data-demo-source>
          <template #icon><text>＋ </text></template>添加
        </NButton>
        <NButton size="small" disabled>不可点击</NButton>
        <NButton loading>处理中</NButton>
        <NButton type="primary" style="--fmp-ui-primary-color: #8a3470">主题色覆盖</NButton>
      </NSpace>
      <text class="demo-result">点击次数：{{ clicks }}</text>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import NButton from 'fuckmp-ui/button'
import NSpace from 'fuckmp-ui/space'

const clicks = ref(0)
function onClick() {
  clicks.value++
}
</script>
