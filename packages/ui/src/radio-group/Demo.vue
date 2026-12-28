<template>
  <view class="demo-page">
    <text class="demo-eyebrow">表单</text>
    <text class="demo-heading">RadioGroup 单选组</text>
    <view class="demo-card">
      <text class="demo-section-title">互斥选择</text>
      <NRadioGroup v-model:value="picked" data-demo-source>
        <NRadio value="vue" label="Vue 3" />
        <NRadio value="native" label="原生小程序" />
        <NRadio value="locked" label="不可选" disabled />
      </NRadioGroup>
      <text class="demo-result">已选：{{ picked }}</text>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import NRadio from 'fuckmp-ui/radio'
import NRadioGroup from 'fuckmp-ui/radio-group'

const picked = ref('vue')
</script>
