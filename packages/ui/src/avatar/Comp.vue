<template fmp-mode="native">
  <view class="fmp-ui-avatar" :class="{ 'fmp-ui-avatar--round': props.round }"
    :style="{
      width: sizePx,
      height: sizePx,
      background: props.color || 'rgb(204, 204, 204)'
    }">
    <image v-if="props.src" class="fmp-ui-avatar__image" :src="props.src" mode="aspectFill" />
    <view v-else class="fmp-ui-avatar__text"><slot /></view>
  </view>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { AvatarProps } from './types'

const props = withDefaults(defineProps<AvatarProps>(), { src: '', size: 'medium', round: false, color: '' })
const sizePx = computed(() => {
  if (typeof props.size === 'number') return props.size + 'px'
  return props.size === 'small' ? '28px' : props.size === 'large' ? '40px' : '34px'
})
</script>

<style scoped fmp-css-vars="preserve">
.fmp-ui-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: var(--fmp-ui-radius, 3px);
  color: #fff;
  font-size: 14px;
}
.fmp-ui-avatar--round { border-radius: 50%; }
.fmp-ui-avatar__image { width: 100%; height: 100%; }
.fmp-ui-avatar__text { color: #fff; }
</style>
