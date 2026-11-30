<script setup>
import { ref } from 'vue'
const storage = ref('untested')
const response = ref('untested')
function save() {
  try {
    localStorage.setItem('dx-test', 'stored')
    storage.value = localStorage.getItem('dx-test')
  } catch (err) { storage.value = err.name }
}
async function request() {
  try {
    const result = await fetch('/pixel.svg')
    response.value = String(result.status)
  } catch (err) { response.value = err.name }
}
</script>
<template>
  <div>
    <button @click="save">Storage</button>
    <button @click="request">Fetch</button>
    <span>{{ storage }} / {{ response }}</span>
  </div>
</template>
