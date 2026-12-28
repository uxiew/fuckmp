<template>
  <view class="demo-page">
    <text class="demo-eyebrow">导航</text>
    <text class="demo-heading">Tabs 标签页</text>
    <view class="demo-card">
      <NTabs v-model:value="tab" :options="options" data-demo-source>
        <text v-if="tab === 'park'">PARKLIFE 内容</text>
        <text v-else>ROCKLIFE 内容</text>
      </NTabs>
      <text class="demo-result">当前：{{ tab }}</text>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import NTabs from 'fuckmp-ui/tabs'

const tab = ref('park')
const options = [{ name: 'park', tab: 'PARKLIFE' }, { name: 'rock', tab: 'ROCKLIFE' }]
</script>
