<template fmp-mode="native">
  <view class="fmp-ui-empty" :class="'fmp-ui-empty--' + props.size">
    <view v-if="props.showIcon" class="fmp-ui-empty__icon">
      <slot name="icon"><view class="fmp-ui-empty__glyph" /></slot>
    </view>
    <view v-if="props.showDescription" class="fmp-ui-empty__description">
      <slot>{{ props.description }}</slot>
    </view>
    <view class="fmp-ui-empty__extra"><slot name="extra" /></view>
  </view>
</template>

<script setup lang="ts">
import type { EmptyProps } from './types'

const props = withDefaults(defineProps<EmptyProps>(), {
  description: 'No Data', showDescription: true, showIcon: true, size: 'medium'
})
</script>

<style scoped fmp-css-vars="preserve">
:host { display: block; width: 100%; }
.fmp-ui-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  padding: 24px 0;
  color: rgb(118, 124, 130);
}
.fmp-ui-empty__glyph {
  width: 48px;
  height: 36px;
  border: 2px solid rgb(194, 194, 194);
  border-radius: 3px;
  background: rgb(250, 250, 252);
}
.fmp-ui-empty--tiny .fmp-ui-empty__glyph { width: 28px; height: 22px; }
.fmp-ui-empty--small .fmp-ui-empty__glyph { width: 36px; height: 28px; }
.fmp-ui-empty--large .fmp-ui-empty__glyph { width: 60px; height: 44px; }
.fmp-ui-empty--huge .fmp-ui-empty__glyph { width: 72px; height: 52px; }
.fmp-ui-empty__description { margin-top: 8px; font-size: 14px; }
.fmp-ui-empty__extra { margin-top: 12px; }
</style>
