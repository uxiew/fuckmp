<template>
  <view class="demo-page">
    <text class="demo-eyebrow">布局</text>
    <text class="demo-heading">Divider 分割线</text>
    <view class="demo-card">
      <text class="demo-section-title">标题位置与虚线</text>
      <text>Oops</text>
      <NDivider data-demo-source />
      <text>Oops</text>
      <NDivider title-placement="left">Left</NDivider>
      <NDivider title-placement="right">Right</NDivider>
      <NDivider dashed>Dashed</NDivider>
      <text>It is</text><NDivider vertical /><text>vertical</text>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import NDivider from 'fuckmp-ui/divider'
</script>
