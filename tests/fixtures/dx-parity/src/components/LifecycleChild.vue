<script setup>
import { onMounted, onUnmounted } from 'vue'
onMounted(() => { console.info('DX child mounted') })
onUnmounted(() => { console.info('DX child unmounted') })
</script>
<template><span id="conditional">Child</span></template>
