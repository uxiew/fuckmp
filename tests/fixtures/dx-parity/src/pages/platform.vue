<script setup>
import { ref } from 'vue'
const shown = ref(true)
function toggle() { shown.value = !shown.value }
</script>
<template>
  <div>
    <div id="target"></div>
    <button @click="toggle">Toggle</button>
    <Teleport to="#target"><span id="teleported">Teleported</span></Teleport>
    <Transition name="fade"><span v-if="shown" id="transitioned">Transitioned</span></Transition>
    <a id="link" href="/pages/index">Home link</a>
    <img id="image" src="/pixel.svg" alt="Test glyph">
  </div>
</template>
<style scoped>
.fade-enter-active, .fade-leave-active { transition: opacity 300ms; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
