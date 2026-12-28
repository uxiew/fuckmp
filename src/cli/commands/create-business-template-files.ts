/**
 * create 命令高级/业务模板文件内容生成。
 */

import type { CreateTemplateFeatures } from './create-basic-template-files.js'

/**
 * 创建高级模板追加文件。
 */
export function createAdvancedTemplateFiles(features: CreateTemplateFeatures = { typescript: true, scss: false }): Record<string, string> {
  const ext = features.typescript ? 'ts' : 'js'
  return {
    'src/store/index.ts': createStore(),
    'src/utils/request.ts': createRequest(),
    'src/pages/profile/index.vue': createProfilePage(ext)
  }
}

/**
 * 创建电商模板追加文件。
 */
export function createEcommerceTemplateFiles(features: CreateTemplateFeatures = { typescript: true, scss: false }): Record<string, string> {
  const ext = features.typescript ? 'ts' : 'js'
  return {
    'src/pages/products/index.vue': createProductsPage(ext),
    'src/pages/cart/index.vue': createCartPage(ext),
    'src/components/ProductCard.vue': createProductCard(ext)
  }
}

/**
 * 创建状态管理
 */
function createStore(): string {
  return `import { reactive } from 'vue'

export const store = reactive({
  user: null,
  loading: false
})
`
}

/**
 * 创建请求工具
 */
function createRequest(): string {
  return `export function request(url: string, options: Omit<Parameters<typeof wx.request>[0], 'url' | 'success' | 'fail'> = {}) {
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      ...options,
      success: resolve,
      fail: reject
    })
  })
}
`
}

/**
 * 创建个人中心页面
 */
function createProfilePage(ext: string): string {
  return `<template>
  <view class="profile-page">
    <text>个人中心</text>
  </view>
</template>

<script setup lang="${ext}">
// 个人中心逻辑
</script>

<style scoped>
.profile-page {
  padding: 20rpx;
}
</style>`
}

/**
 * 创建商品列表页面
 */
function createProductsPage(ext: string): string {
  return `<template>
  <view class="products-page">
    <ProductCard
      v-for="product in products"
      :key="product.id"
      :product="product"
    />
  </view>
</template>

<script setup lang="${ext}">
import { ref } from 'vue'
import ProductCard from '@/components/ProductCard.vue'

const products = ref([])
</script>

<style scoped>
.products-page {
  padding: 20rpx;
}
</style>`
}

/**
 * 创建购物车页面
 */
function createCartPage(ext: string): string {
  return `<template>
  <view class="cart-page">
    <text>购物车</text>
  </view>
</template>

<script setup lang="${ext}">
// 购物车逻辑
</script>

<style scoped>
.cart-page {
  padding: 20rpx;
}
</style>`
}

/**
 * 创建商品卡片组件（按语言特性输出 TS 类型或纯 JS 运行时 props 声明）
 */
function createProductCard(ext: string): string {
  const propsMacro = ext === 'ts'
    ? `defineProps<{
  product: {
    id: string
    name: string
    price: number
    image: string
  }
}>()`
    : `defineProps({
  product: {
    type: Object,
    required: true
  }
})`

  return `<template>
  <view class="product-card">
    <image :src="product.image" class="image" />
    <view class="info">
      <text class="name">{{ product.name }}</text>
      <text class="price">¥{{ product.price }}</text>
    </view>
  </view>
</template>

<script setup lang="${ext}">
${propsMacro}
</script>

<style scoped>
.product-card {
  display: flex;
  padding: 20rpx;
  border-bottom: 1rpx solid #eee;
}

.image {
  width: 120rpx;
  height: 120rpx;
  margin-right: 20rpx;
}

.info {
  flex: 1;
}

.name {
  display: block;
  font-size: 28rpx;
  margin-bottom: 10rpx;
}

.price {
  color: #ff6b35;
  font-size: 32rpx;
  font-weight: bold;
}
</style>`
}
