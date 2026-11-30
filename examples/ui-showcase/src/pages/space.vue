<template>
  <view class="demo-page">
    <text class="demo-eyebrow">布局 · 编译期内联</text>
    <text class="demo-heading">Space 间距</text>
    <view class="demo-card">
      <text class="demo-section-title">水平与居中</text>
      <NSpace :size="12" justify="center">
        <text class="demo-tile">A</text><text class="demo-tile">B</text><text class="demo-tile">C</text>
      </NSpace>
    </view>
    <view class="demo-card">
      <text class="demo-section-title">垂直</text>
      <NSpace :size="6" :vertical="true">
        <text class="demo-tile">一</text><text class="demo-tile">二</text>
      </NSpace>
    </view>
    <view class="demo-card"><text class="demo-code" selectable>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import NSpace from 'fuckmp-ui/space'

const snippet = '<NSpace :size="12" justify="center">…</NSpace>'
</script>
