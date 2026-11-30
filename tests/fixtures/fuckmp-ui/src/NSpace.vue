<template>
  <view class="n-space" :style="{ gap: props.gap + 'px' }">
    <view class="n-space-leading"><slot name="leading">Default leading</slot></view>
    <view v-if="props.vertical" class="n-space-marker">{{ props.label }}</view>
    <slot />
  </view>
</template>

<script setup lang="ts">
const props = withDefaults(defineProps<{
  gap?: number
  vertical?: boolean
  label?: string
}>(), { gap: 8, vertical: false, label: "It's spaced" })
</script>

<style scoped>
.n-space { display: flex; }
.n-space-leading, .n-space-marker { flex-shrink: 0; }
</style>
