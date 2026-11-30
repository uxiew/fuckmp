<template>
  <button class="n-button" :class="{ 'n-button-round': props.round }"
    :disabled="props.disabled || props.loading" :loading="props.loading" @click="handleClick">
    <text>{{ props.type }} {{ props.size }}</text>
    <slot name="icon" />
    <slot />
  </button>
</template>

<script setup lang="ts">
const props = withDefaults(defineProps<{
  type?: 'default' | 'primary'
  size?: 'small' | 'medium' | 'large'
  round?: boolean
  disabled?: boolean
  loading?: boolean
}>(), { type: 'default', size: 'medium', round: false, disabled: false, loading: false })
const emit = defineEmits<{ click: [value: string] }>()
function handleClick() {
  if (!props.disabled && !props.loading) emit('click', props.type)
}
</script>

<style scoped>
.n-button-round { border-radius: 40px; }
</style>
