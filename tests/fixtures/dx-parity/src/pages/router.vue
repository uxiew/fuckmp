<script setup>
import { useRouter } from 'vue-router'
const router = useRouter()
function goHome() { router.push('/pages/index') }
</script>
<template><button @click="goHome">Router push</button></template>
