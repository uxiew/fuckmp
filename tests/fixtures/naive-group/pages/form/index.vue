<template>
  <view>
    <NCheckboxGroup v-model:value="picked">
      <NCheckbox v-for="option in options" :key="option" :value="option" :label="option" />
    </NCheckboxGroup>
    <NInput v-model:value="text" placeholder="name" />
    <NSwitch v-model:checked="enabled" />
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import NCheckboxGroup from '../../components/NCheckboxGroup.vue'
import NCheckbox from '../../components/NCheckbox.vue'
import NInput from '../../components/NInput.vue'
import NSwitch from '../../components/NSwitch.vue'

const picked = ref<string[]>(['a'])
const options = ref(['a', 'b', 'c'])
const text = ref('')
const enabled = ref(false)
</script>
