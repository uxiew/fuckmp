<template>
  <view class="demo-page">
    <text class="demo-eyebrow">表单</text>
    <text class="demo-heading">Checkbox 复选框</text>
    <view class="demo-card">
      <text class="demo-section-title">独立使用</text>
      <NCheckbox v-model:checked="checked" label="已阅读开发指南" data-demo-source />
      <text class="demo-result">已勾选：{{ checked ? '是' : '否' }}</text>
    </view>
    <view class="demo-card">
      <text class="demo-section-title">默认插槽与禁用项</text>
      <NCheckboxGroup v-model:value="selected">
        <NCheckbox value="tips"><text>接收开发提示</text></NCheckbox>
        <NCheckbox value="locked" label="不可修改" :disabled="true" />
      </NCheckboxGroup>
      <text class="demo-result">已选：{{ summary }}</text>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import NCheckbox from 'fuckmp-ui/checkbox'
import NCheckboxGroup from 'fuckmp-ui/checkbox-group'

const selected = ref(['locked'])
const checked = ref(false)
const summary = computed(() => selected.value.join('、'))
</script>
