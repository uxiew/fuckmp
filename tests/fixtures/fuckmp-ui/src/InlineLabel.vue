<template fmp-mode="inline"><text>{{ caption }}</text></template>
<script setup lang="ts">
const { value: caption = 'fallback' } = defineProps<{ value?: string }>()
</script>
