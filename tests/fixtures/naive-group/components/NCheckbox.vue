<template>
  <view class="n-checkbox {{ checked ? 'n-checkbox--checked' : '' }}" @tap="onTap">{{ label }}</view>
</template>

<script setup lang="ts">
import { computed, inject } from 'vue'

const props = defineProps<{ value: string; label?: string }>()
const group = inject('n-checkbox-group', null)
const checked = computed(() => group ? group.value.value.includes(props.value) : false)

function onTap() {
  if (group && !group.disabled.value) group.toggle(props.value, !checked.value)
}
</script>
