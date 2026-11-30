<template>
  <view class="n-switch {{ checked ? 'n-switch--on' : '' }}" @tap="flip" />
</template>

<script setup lang="ts">
const checked = defineModel<boolean>('checked', { default: false })

function flip() {
  checked.value = !checked.value
}
</script>
