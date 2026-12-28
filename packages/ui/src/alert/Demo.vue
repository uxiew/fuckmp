<template>
  <view class="demo-page">
    <text class="demo-eyebrow">反馈</text>
    <text class="demo-heading">Alert 提示</text>
    <view class="demo-card">
      <text class="demo-section-title">类型与关闭</text>
      <NSpace :vertical="true" :size="12">
        <NAlert title="Default Text" data-demo-source>Gee it's good to be back home</NAlert>
        <NAlert title="Info Text" type="info">Gee it's good to be back home</NAlert>
        <NAlert title="Success Text" type="success">Leave it till tomorrow to unpack my case</NAlert>
        <NAlert title="Warning Text" type="warning">Honey disconnect the phone</NAlert>
        <NAlert title="Error Text" type="error" closable>I'm back in the U.S.S.R.</NAlert>
      </NSpace>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import NAlert from 'fuckmp-ui/alert'
import NSpace from 'fuckmp-ui/space'
</script>
