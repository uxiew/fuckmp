<template>
  <view class="demo-page">
    <text class="demo-eyebrow">数据展示</text>
    <text class="demo-heading">Tag 标签</text>
    <view class="demo-card">
      <text class="demo-section-title">类型与可关闭</text>
      <NSpace>
        <NTag data-demo-source>Real Love</NTag>
        <NTag type="success">Yes It Is</NTag>
        <NTag type="warning">I'm Down</NTag>
        <NTag type="error">Yesterday</NTag>
        <NTag type="info">Info</NTag>
        <NTag type="primary" closable @close="closed = true">Closable</NTag>
        <NTag round>Round</NTag>
        <NTag v-model:checked="checked" checkable>Checkable</NTag>
      </NSpace>
      <text class="demo-result">关闭：{{ closed ? '是' : '否' }} · 选中：{{ checked ? '是' : '否' }}</text>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import NTag from 'fuckmp-ui/tag'
import NSpace from 'fuckmp-ui/space'

const closed = ref(false)
const checked = ref(false)
</script>
