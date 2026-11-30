<script setup>
import { ref, computed, watch, watchEffect, onMounted, nextTick } from 'vue'
import LifecycleChild from '../components/LifecycleChild.vue'
const count = ref(0)
const parent = ref(0)
const stopped = ref(0)
const prevented = ref(0)
const once = ref(0)
const phase = ref('initial')
const visible = ref(true)
const observed = ref('')
const effect = ref('')
const rows = ref([{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }])
const doubled = computed(() => count.value * 2)
watch(count, (value) => { observed.value = 'watch ' + value })
watchEffect(() => { effect.value = 'effect ' + count.value })
onMounted(() => { phase.value = 'mounted' })
function update() {
  count.value++
  rows.value = [rows.value[1], rows.value[0]]
  nextTick(() => { phase.value = 'tick ' + count.value })
}
function toggle() { visible.value = !visible.value }
function parentClick() { parent.value++ }
function stopClick() { stopped.value++ }
function preventClick() { prevented.value++ }
function onceClick() { once.value++ }
</script>
<template>
  <div>
    <button @click="update">Update state</button>
    <button @click="visible = !visible">Toggle visibility</button>
    <button @click="toggle">Toggle via method</button>
    <span id="reactivity">{{ count }} {{ doubled }} {{ observed }} {{ effect }} {{ phase }}</span>
    <div @click="parent++">
      <button @click.stop="stopped++">Stop</button>
    </div>
    <button @click.prevent="prevented++">Prevent</button>
    <button @click.once="once++">Once</button>
    <div @click="parentClick"><button @click.stop="stopClick">Named stop</button></div>
    <button @click.prevent="preventClick">Named prevent</button>
    <button @click.once="onceClick">Named once</button>
    <div id="events">{{ parent }} {{ stopped }} {{ prevented }} {{ once }}</div>
    <div id="show" v-show="visible">Shown</div>
    <LifecycleChild v-if="visible" />
    <span v-for="row in rows" :key="row.id">{{ row.name }}</span>
  </div>
</template>
