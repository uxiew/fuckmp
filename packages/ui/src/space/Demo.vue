<template>
  <view class="demo-page">
    <text class="demo-eyebrow">布局 · 编译期内联</text>
    <text class="demo-heading">Space 间距</text>
    <view class="demo-card">
      <text class="demo-section-title">水平与居中</text>
      <NSpace size="large" justify="center" align="center" data-demo-source>
        <text class="demo-tile">A</text><text class="demo-tile">B</text><text class="demo-tile">C</text>
      </NSpace>
    </view>
    <view class="demo-card">
      <text class="demo-section-title">窄容器中的换行（下方是禁用换行）</text>
      <NSpace size="small" style="width: 140px">
        <text class="demo-tile">项目 A</text><text class="demo-tile">项目 B</text>
        <text class="demo-tile">项目 C</text><text class="demo-tile">项目 D</text>
      </NSpace>
      <NSpace size="small" style="width: 140px" :wrap="false">
        <text class="demo-tile">项目 A</text><text class="demo-tile">项目 B</text>
        <text class="demo-tile">项目 C</text><text class="demo-tile">项目 D</text>
      </NSpace>
    </view>
    <view class="demo-card">
      <text class="demo-section-title">垂直</text>
      <NSpace :size="6" :vertical="true">
        <text class="demo-tile">一</text><text class="demo-tile">二</text>
      </NSpace>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import NSpace from 'fuckmp-ui/space'

</script>
