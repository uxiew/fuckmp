<script setup>
import { ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
const result = ref('loading')
onLoad(async () => {
  result.value = await Promise.resolve('awaited')
})
</script>
<template><span>{{ result }}</span></template>
