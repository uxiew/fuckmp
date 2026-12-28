<template fmp-mode="native">
  <view v-if="props.vertical" class="fmp-ui-divider fmp-ui-divider--vertical" />
  <view v-else class="fmp-ui-divider" :class="'fmp-ui-divider--' + props.titlePlacement">
    <view class="fmp-ui-divider__line" :class="{ 'fmp-ui-divider__line--dashed': props.dashed }" />
    <view class="fmp-ui-divider__title"><slot /></view>
    <view class="fmp-ui-divider__line" :class="{ 'fmp-ui-divider__line--dashed': props.dashed }" />
  </view>
</template>

<script setup lang="ts">
import type { DividerProps } from './types'

const props = withDefaults(defineProps<DividerProps>(), {
  dashed: false, vertical: false, titlePlacement: 'center'
})
</script>

<style scoped fmp-css-vars="preserve">
.fmp-ui-divider {
  display: flex;
  align-items: center;
  margin: 16px 0;
  color: rgb(31, 34, 37);
  font-size: 14px;
}
.fmp-ui-divider--vertical {
  display: inline-block;
  width: 1px;
  height: 1em;
  margin: 0 8px;
  vertical-align: middle;
  background: var(--fmp-ui-divider-color, rgb(239, 239, 245));
}
.fmp-ui-divider__line {
  flex: 1;
  height: 1px;
  background: var(--fmp-ui-divider-color, rgb(239, 239, 245));
}
.fmp-ui-divider__line--dashed {
  height: 0;
  background: transparent;
  border-top: 1px dashed var(--fmp-ui-divider-color, rgb(239, 239, 245));
}
.fmp-ui-divider__title { padding: 0 12px; }
.fmp-ui-divider--left .fmp-ui-divider__line:first-child { flex: 0 0 28px; }
.fmp-ui-divider--right .fmp-ui-divider__line:last-child { flex: 0 0 28px; }
</style>
