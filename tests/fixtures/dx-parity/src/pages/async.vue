<script setup>
const result = await Promise.resolve('awaited')
</script>
<template><span>{{ result }}</span></template>
