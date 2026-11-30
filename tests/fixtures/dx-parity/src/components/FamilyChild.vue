<script setup lang="ts">
import { computed, inject } from 'vue'
const props = withDefaults(defineProps<{ label?: string }>(), { label: 'default label' })
const emit = defineEmits<{ answer: [value: string] }>()
const color = inject('color')
const summary = computed(() => props.label + ' / ' + color?.value)
function getStatus() { return 'exposed' }
function answer() { emit('answer', props.label) }
defineExpose({ getStatus })
</script>
<template>
  <div>
    <span id="summary">{{ summary }}</span>
    <span id="injected">{{ color }}</span>
    <button @click="answer">Emit</button>
    <slot />
    <slot name="badge" />
    <slot name="item" :label="summary" />
  </div>
</template>
