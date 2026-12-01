<script setup>
import { ref } from 'vue'
import ModelField from '../components/ModelField.vue'
const name = ref('')
const notes = ref('')
const agree = ref(false)
const fruit = ref('a')
const child = ref('seed')
const inputs = ref(0)
</script>
<template>
  <div>
    <input id="name" v-model="name" @input="inputs++" placeholder="Name">
    <textarea id="notes" v-model="notes" placeholder="Notes"></textarea>
    <label><input id="agree" type="checkbox" v-model="agree">Agree</label>
    <select id="fruit" v-model="fruit"><option value="a">Apple</option><option value="b">Banana</option></select>
    <ModelField v-model="child" />
    <div id="values">{{ name }} / {{ notes }} / {{ agree }} / {{ fruit }} / {{ child }} / {{ inputs }}</div>
  </div>
</template>
