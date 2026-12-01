<script setup>
import { ref } from 'vue'
import StyleChild from '../components/StyleChild.vue'
const tone = ref('#1e58b2')
const active = ref(false)
function toggle() {
  active.value = !active.value
  tone.value = active.value ? '#b21e53' : '#1e58b2'
}
</script>
<template>
  <div>
    <button @click="toggle">Toggle CSS</button>
    <div id="line" class="line">10px padding / 1px border</div>
    <div id="object" :class="{ active }" :style="{ color: tone }">Object</div>
    <div id="array" :class="['line', { active }]" :style="[{ color: tone }, { paddingLeft: '10px' }]">Array</div>
    <div id="bound" class="bound">CSS v-bind</div>
    <div id="global" class="global">Root var</div>
    <StyleChild />
  </div>
</template>
<style scoped>
.line { padding: 10px; border: 1px solid #123456; }
.active { background: #ddeeff; }
.bound { color: v-bind(tone); }
.global { color: var(--brand); }
:deep(.inner) { color: #007844; }
</style>
