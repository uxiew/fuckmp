<template fmp-mode="inline">
  <view class="fmp-ui-space" :class="{ 'fmp-ui-space--vertical': props.vertical }"
    :style="{ gap: props.size + 'px', justifyContent: props.justify }"><slot /></view>
</template>

<script setup lang="ts">
import type { SpaceProps } from './types'

const props = withDefaults(defineProps<SpaceProps>(), { size: 8, vertical: false, justify: 'start' })
</script>

<style scoped>
.fmp-ui-space { display: flex; flex-wrap: wrap; }
.fmp-ui-space--vertical { flex-direction: column; align-items: flex-start; }
</style>
