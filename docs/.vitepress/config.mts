import { defineConfig } from 'vitepress'

const BASE = '/fuckmp/'

export default defineConfig({
  lang: 'zh-CN',
  title: 'FuckMP',
  description: 'Zero-VDOM Vue 3.5+ 微信小程序编译器（WebView + Skyline 双引擎）',
  base: BASE,
  lastUpdated: true,
  srcExclude: [
    'README.md',
    'TODO.md',
    'remediation-plan.md',
    'runtime_enhancement_plan.md',
    'runtime_proxy_system_achievement.md',
    'phase-1-p-acceptance.md',
    'history-session/**',
    'plan/**',
    'acceptance/**'
  ],
  ignoreDeadLinks: true,

  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${BASE}favicon.svg` }],
    ['meta', { name: 'theme-color', content: '#18a058' }]
  ],

  markdown: {
    config(md) {
      const defaultCodeInline = md.renderer.rules.code_inline
      if (defaultCodeInline) {
        md.renderer.rules.code_inline = (tokens, idx, options, env, self) => {
          tokens[idx].attrSet('v-pre', '')
          return defaultCodeInline(tokens, idx, options, env, self)
        }
      }
    }
  },

  themeConfig: {
    logo: '/logo.svg',
    siteTitle: 'FuckMP',

    search: {
      provider: 'local'
    },

    nav: [
      { text: '快速上手', link: '/vue3_to_miniprogram_guide' },
      { text: '特性与配置', link: '/features' },
      { text: '迁移与验收', link: '/migration-guide' },
      { text: 'FuckMP UI', link: 'https://uxiew.github.io/fuckmp-ui/' }
    ],

    sidebar: [
      {
        text: '入门指南',
        items: [
          { text: 'Vue 3 小程序开发指南', link: '/vue3_to_miniprogram_guide' },
          { text: '特性矩阵与语法支持', link: '/features' },
          { text: '配置指南', link: '/config-guide' },
          { text: 'WXS 视图层交互', link: '/wxs-guide' }
        ]
      },
      {
        text: '架构与边界',
        items: [
          { text: 'Native-first 运行时边界', link: '/native-first-runtime-boundary' },
          { text: '原生模板契约', link: '/native-template-contract' },
          { text: 'Computed 与 Watch 语义', link: '/native-computed-watch-semantics' },
          { text: 'UI 组件库编译契约', link: '/ui-component-contract' },
          { text: '插件架构', link: '/plugin-architecture' }
        ]
      },
      {
        text: '迁移与验收',
        items: [
          { text: '真实项目迁移指南', link: '/migration-guide' },
          { text: 'DevTools 自动化验收', link: '/automation' },
          { text: '平台基线', link: '/latest-platform-baseline' }
        ]
      }
    ],

    socialLinks: [
      { icon: 'github', link: 'https://github.com/uxiew/fuckmp' }
    ],

    outline: {
      level: [2, 3],
      label: '本页目录'
    },

    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Copyright © 2026 uxiew'
    }
  }
})
