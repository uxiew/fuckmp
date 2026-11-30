<template>
  <view class="demo-page">
    <text class="demo-eyebrow">表单</text>
    <text class="demo-heading">CheckboxGroup 复选组</text>
    <view class="demo-card">
      <text class="demo-section-title">动态选项和程序赋值</text>
      <NCheckboxGroup v-model:value="selected" data-demo-source>
        <NCheckbox v-for="option in options" :key="option.value" :value="option.value" :label="option.label" />
      </NCheckboxGroup>
      <text class="demo-result">已选：{{ summary }}</text>
      <button size="mini" @tap="selectAll">全选</button>
      <button size="mini" @tap="reset">恢复默认选中项</button>
    </view>
    <view class="demo-card"><text class="demo-code" user-select>{{ snippet }}</text></view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import NCheckbox from 'fuckmp-ui/checkbox'
import NCheckboxGroup from 'fuckmp-ui/checkbox-group'

const options = [{ value: 'vue', label: 'Vue 3' }, { value: 'native', label: '原生小程序' }]
const selected = ref(['vue'])
const summary = computed(() => selected.value.join('、'))
function reset() {
  selected.value = ['vue']
}
function selectAll() {
  selected.value = options.map(option => option.value)
}
</script>
