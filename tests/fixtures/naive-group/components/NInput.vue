<template>
  <input class="n-input" :value="value" :placeholder="placeholder" @input="onInput" />
</template>

<script setup lang="ts">
defineProps<{ placeholder?: string }>()
const value = defineModel<string>('value', { default: '' })

function onInput(event: { detail: { value: string } }) {
  value.value = event.detail.value
}
</script>
