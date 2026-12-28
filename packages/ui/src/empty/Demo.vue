<template>
  <view class="demo-page">
    <text class="demo-eyebrow">数据展示</text>
    <text class="demo-heading">Empty 空状态</text>
    <view class="demo-card">
      <NEmpty description="You can't find anything" data-demo-source>
        <template #extra>
          <NButton size="small">Find Something New</NButton>
        </template>
      </NEmpty>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import NEmpty from 'fuckmp-ui/empty'
import NButton from 'fuckmp-ui/button'
</script>
