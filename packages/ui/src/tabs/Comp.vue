<template fmp-mode="native">
  <view class="fmp-ui-tabs">
    <view class="fmp-ui-tabs__nav">
      <view v-for="item in props.options" :key="item.name" class="fmp-ui-tabs__tab"
        :class="{ 'fmp-ui-tabs__tab--active': value === item.name }" @tap="select(item.name)">
        <text class="fmp-ui-tabs__label">{{ item.tab }}</text>
        <view v-if="value === item.name" class="fmp-ui-tabs__bar" />
      </view>
    </view>
    <view class="fmp-ui-tabs__pane"><slot /></view>
  </view>
</template>

<script setup lang="ts">
import type { TabsProps } from './types'

const props = withDefaults(defineProps<TabsProps>(), { options: () => [] })
const value = defineModel<string>('value', { default: '' })

function select(name: string) {
  value.value = name
}
</script>

<style scoped fmp-css-vars="preserve">
:host { display: block; width: 100%; }
.fmp-ui-tabs { width: 100%; color: var(--fmp-ui-text-color, rgb(51, 54, 57)); }
.fmp-ui-tabs__nav {
  display: flex;
  flex-direction: row;
  column-gap: 36px;
  border-bottom: 1px solid rgb(239, 239, 245);
}
.fmp-ui-tabs__tab {
  position: relative;
  padding: 10px 0;
}
.fmp-ui-tabs__label { font-size: 14px; color: rgb(31, 34, 37); }
.fmp-ui-tabs__tab--active .fmp-ui-tabs__label { color: var(--fmp-ui-primary-color, #18a058); }
.fmp-ui-tabs__bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: var(--fmp-ui-primary-color, #18a058);
}
.fmp-ui-tabs__pane { padding: 12px 0 0; }
</style>
