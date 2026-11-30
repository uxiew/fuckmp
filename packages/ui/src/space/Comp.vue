<template fmp-mode="inline">
  <view class="fmp-ui-space" :class="{ 'fmp-ui-space--vertical': props.vertical }"
    :style="{
      gap: (props.size === 'small' ? 4 : props.size === 'medium' ? 8 : props.size === 'large' ? 12 : props.size) + 'px',
      justifyContent: props.justify,
      alignItems: props.align || (props.vertical ? 'flex-start' : 'stretch'),
      flexWrap: props.wrap ? 'wrap' : 'nowrap'
    }"><slot /></view>
</template>

<script setup lang="ts">
import type { SpaceProps } from './types'

const props = withDefaults(defineProps<SpaceProps>(), { size: 'medium', vertical: false, justify: 'start', align: '', wrap: true })
</script>

<style scoped>
.fmp-ui-space { display: flex; }
.fmp-ui-space--vertical { flex-direction: column; }
</style>
