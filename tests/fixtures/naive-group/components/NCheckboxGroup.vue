<template>
  <view class="n-checkbox-group"><slot /></view>
</template>

<script setup lang="ts">
import { computed, provide } from 'vue'

const props = defineProps<{ disabled?: boolean }>()
const value = defineModel<string[]>('value', { default: () => [] })
const mergedDisabled = computed(() => props.disabled === true)

function toggle(item: string, checked: boolean) {
  const next = value.value.filter(entry => entry !== item)
  if (checked) next.push(item)
  value.value = next
}

provide('n-checkbox-group', { value, disabled: mergedDisabled, toggle })
</script>
