<script setup>
import { provide, ref } from 'vue'
import FamilyChild from '../components/FamilyChild.vue'
const color = ref('red')
const heard = ref('')
const child = ref(null)
const exposed = ref('untested')
provide('color', color)
function checkRef() { exposed.value = child.value?.getStatus() ?? 'missing' }
function changeColor() { color.value = 'blue' }
function receive(value) { heard.value = value }
</script>
<template>
  <div>
    <button @click="changeColor">Change injection</button>
    <button @click="checkRef">Read exposed child</button>
    <FamilyChild ref="child" @answer="receive">
      <span>Default slot</span>
      <template #badge><span>Named slot</span></template>
      <template #item="{ label }"><span>Scoped: {{ label }}</span></template>
    </FamilyChild>
    <span id="heard">{{ heard }}</span>
    <span id="exposed">{{ exposed }}</span>
  </div>
</template>
