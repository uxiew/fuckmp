<template>
  <view class="demo-page">
    <text class="demo-eyebrow">数据展示</text>
    <text class="demo-heading">Badge 徽标</text>
    <view class="demo-card">
      <text class="demo-section-title">数值、圆点与上限</text>
      <NSpace :size="24" align="center">
        <NBadge :value="value" :max="15" data-demo-source>
          <NAvatar>UI</NAvatar>
        </NBadge>
        <NBadge :value="value" dot>
          <NAvatar>UI</NAvatar>
        </NBadge>
        <NBadge :value="120" :max="99">
          <NAvatar>UI</NAvatar>
        </NBadge>
      </NSpace>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import NBadge from 'fuckmp-ui/badge'
import NAvatar from 'fuckmp-ui/avatar'
import NSpace from 'fuckmp-ui/space'

const value = ref(5)
</script>
