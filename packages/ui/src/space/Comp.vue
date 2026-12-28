<template fmp-mode="inline">
  <view class="fmp-ui-space" :class="{ 'fmp-ui-space--vertical': props.vertical, 'fmp-ui-space--reverse': props.reverse }"
    :style="{
      gap: props.size === 'small' ? '4px 8px' : props.size === 'medium' ? '8px 12px' : props.size === 'large' ? '12px 16px' : props.size + 'px',
      justifyContent: props.justify,
      alignItems: props.align || (props.vertical ? 'flex-start' : 'stretch'),
      flexWrap: props.wrap ? 'wrap' : 'nowrap',
      flexDirection: props.vertical ? (props.reverse ? 'column-reverse' : 'column') : (props.reverse ? 'row-reverse' : 'row')
    }"><slot /></view>
</template>

<script setup lang="ts">
import type { SpaceProps } from './types'

const props = withDefaults(defineProps<SpaceProps>(), {
  size: 'medium', vertical: false, reverse: false, justify: 'start', align: '', wrap: true
})
</script>

<style scoped>
.fmp-ui-space { display: flex; }
</style>
