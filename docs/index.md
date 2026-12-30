---
layout: home

hero:
  name: FuckMP
  text: Zero-VDOM Vue 3.5+ 微信小程序编译器
  tagline: 编译期直出原生 WXML / WXSS / JS / JSON，支持 WebView 与 Skyline 双引擎。
  image:
    src: /logo.svg
    alt: FuckMP Logo
  actions:
    - theme: brand
      text: 快速上手
      link: /vue3_to_miniprogram_guide
    - theme: alt
      text: FuckMP UI 组件库
      link: https://uxiew.github.io/fuckmp-ui/
    - theme: alt
      text: GitHub
      link: https://github.com/uxiew/fuckmp

features:
  - icon: ⚡
    title: Zero-VDOM Native-first
    details: 无虚拟 DOM 桥接与运行时 DOM 模拟，编译期直出可审计的原生小程序代码，极低 setData 开销。
  - icon: 🧩
    title: Vue 3.5+ & 内联零实例
    details: 支持 script setup、defineModel、useSlots、useId、WXS 与 fmp-mode="inline" 零实例容器展开。
  - icon: 🚀
    title: WebView + Skyline 双引擎
    details: 内置 wcc / wcsc 校验与真实微信开发者工具双引擎自动化验收，平滑适配 glass-easel。
  - icon: 🎨
    title: 配套 FuckMP UI 生态
    details: 129 个 Naive UI 风格原生组件、24 个内联容器与 5 个编译期静态 Composable，开箱即用。
---
