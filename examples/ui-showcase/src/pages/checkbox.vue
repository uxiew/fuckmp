<template>
  <view class="demo-page">
    <text class="demo-eyebrow">表单</text>
    <text class="demo-heading">Checkbox 复选框</text>
    <view class="demo-card">
      <text class="demo-section-title">默认插槽与禁用项</text>
      <NCheckboxGroup v-model:value="selected">
        <NCheckbox value="tips"><text>接收开发提示</text></NCheckbox>
        <NCheckbox value="locked" label="不可修改" :disabled="true" />
      </NCheckboxGroup>
      <text class="demo-result">已选：{{ summary }}</text>
    </view>
    <view class="demo-card"><text class="demo-code" selectable>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import NCheckbox from 'fuckmp-ui/checkbox'
import NCheckboxGroup from 'fuckmp-ui/checkbox-group'

const selected = ref(['locked'])
const summary = computed(() => selected.value.join('、'))
const snippet = '<NCheckbox value="tips">接收开发提示</NCheckbox>'
</script>
