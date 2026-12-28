<template>
  <view class="demo-page">
    <text class="demo-eyebrow">基础</text>
    <text class="demo-heading">Button 按钮</text>
    <view class="demo-card">
      <text class="demo-section-title">类型</text>
      <NSpace :size="8">
        <NButton>Default</NButton>
        <NButton type="tertiary">Tertiary</NButton>
        <NButton type="primary">Primary</NButton>
        <NButton type="info">Info</NButton>
        <NButton type="success">Success</NButton>
        <NButton type="warning">Warning</NButton>
        <NButton type="error">Error</NButton>
      </NSpace>
    </view>
    <view class="demo-card">
      <text class="demo-section-title">尺寸、幽灵、虚线与文字</text>
      <NSpace :size="8" align="center">
        <NButton size="tiny">Tiny</NButton>
        <NButton size="small">Small</NButton>
        <NButton size="medium">Medium</NButton>
        <NButton size="large">Large</NButton>
      </NSpace>
      <NSpace :size="8" style="margin-top: 12px">
        <NButton ghost type="primary">Ghost</NButton>
        <NButton dashed type="primary">Dashed</NButton>
        <NButton text type="primary">Text</NButton>
        <NButton type="primary" round>Round</NButton>
        <NButton type="primary" circle>
          <template #icon><text>＋</text></template>
        </NButton>
      </NSpace>
    </view>
    <view class="demo-card">
      <text class="demo-section-title">状态与点击</text>
      <NSpace :size="10" :vertical="true">
        <NButton type="primary" round @click="onClick" data-demo-source>
          <template #icon><text>＋</text></template>添加
        </NButton>
        <NButton size="small" disabled>不可点击</NButton>
        <NButton loading>处理中</NButton>
        <NButton type="primary" block>块级按钮</NButton>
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
