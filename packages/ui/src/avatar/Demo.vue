<template>
  <view class="demo-page">
    <text class="demo-eyebrow">数据展示</text>
    <text class="demo-heading">Avatar 头像</text>
    <view class="demo-card">
      <text class="demo-section-title">尺寸与圆形</text>
      <NSpace align="end">
        <NAvatar size="small" data-demo-source>S</NAvatar>
        <NAvatar>M</NAvatar>
        <NAvatar size="large">L</NAvatar>
        <NAvatar round>R</NAvatar>
        <NAvatar color="#18a058">N</NAvatar>
      </NSpace>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import NAvatar from 'fuckmp-ui/avatar'
import NSpace from 'fuckmp-ui/space'
</script>
