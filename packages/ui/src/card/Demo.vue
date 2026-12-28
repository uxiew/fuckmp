<template>
  <view class="demo-page">
    <text class="demo-eyebrow">数据展示</text>
    <text class="demo-heading">Card 卡片</text>
    <view class="demo-card">
      <text class="demo-section-title">基础与插槽</text>
      <NCard title="Card" data-demo-source>
        <template #header-extra><text>更多</text></template>
        Card Content
        <template #footer><text>页脚</text></template>
      </NCard>
    </view>
    <view class="demo-card">
      <text class="demo-section-title">无边框与嵌入</text>
      <NCard title="Borderless" :bordered="false">Card Content</NCard>
      <NCard title="Embedded" embedded :bordered="false">Tonight I am a rock n roll star</NCard>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import NCard from 'fuckmp-ui/card'
</script>
