<template>
  <view class="demo-page">
    <text class="demo-eyebrow">反馈</text>
    <text class="demo-heading">Spin 加载</text>
    <view class="demo-card">
      <text class="demo-section-title">包裹内容</text>
      <NSpin :show="show" description="加载中" data-demo-source>
        <NAlert title="La La La" type="success">Leave it till tomorrow to unpack my case.</NAlert>
      </NSpin>
      <NButton style="margin-top: 12px" @click="show = !show">切换加载</NButton>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import NSpin from 'fuckmp-ui/spin'
import NAlert from 'fuckmp-ui/alert'
import NButton from 'fuckmp-ui/button'

const show = ref(true)
</script>
