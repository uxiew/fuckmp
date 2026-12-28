/**
 * 配置生成器纯工具函数。
 */

import { isDeepStrictEqual } from 'node:util'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UserConfig } from '@/config/user-config.js'
import type { AppConfig, ComponentConfig, PageConfig, TabBarItem, WindowConfig } from '@/types/index.js'
export {
  buildProjectConfig,
  buildSitemapConfig,
  buildTSConfig
} from './config-file-generator-utils.js'

/**
 * 生成 app.json 配置对象。
 */
export function buildAppConfig(
  pages: string[],
  userAppConfig: UserConfig['app'],
  defaultWindowConfig: WindowConfig,
  pageTitles?: Record<string, string>
): AppConfig {
  const appConfig: AppConfig = {
    pages,
    window: {
      ...defaultWindowConfig,
      ...(userAppConfig?.window || {})
    },
    sitemapLocation: 'sitemap.json'
  }

  if (userAppConfig) {
    const { window: _window, tabBar: _tabBar, subpackages: _subpackages, subPackages: _subPackages, ...otherConfig } = userAppConfig
    Object.assign(appConfig, otherConfig)
  }

  const configured = configuredSubpackages(userAppConfig)
  const subpackages = buildSubpackages(pages, configured, userAppConfig?.pages)
  if (subpackages.length > 0 || userAppConfig?.subpackages || userAppConfig?.subPackages) {
    appConfig.subpackages = subpackages
  }

  const mainRoutes = new Set(pages.filter(page => !appConfig.subpackages?.some(pkg => page.startsWith(pkg.root + '/'))))
  const mainPages = [...new Set([...(userAppConfig?.pages ?? []).filter(page => mainRoutes.has(page)), ...mainRoutes])]
  appConfig.pages = mainPages
  const tabBarPages = selectTabBarPages(mainPages, userAppConfig)
  const userTabBarConfig = userAppConfig?.tabBar
  if (tabBarPages.length >= 2 && userTabBarConfig) {
    appConfig.tabBar = {
      color: userTabBarConfig.color || '#7A7E83',
      selectedColor: userTabBarConfig.selectedColor || '#3cc51f',
      backgroundColor: userTabBarConfig.backgroundColor || '#ffffff',
      borderStyle: userTabBarConfig.borderStyle === 'white' ? 'white' : 'black',
      list: tabBarPages.map(page => buildTabBarItem(page, userTabBarConfig, pageTitles))
    }
  }

  return appConfig
}

/**
 * 生成页面配置对象。
 */
export function buildPageConfig(
  pagePath: string,
  pageTitles?: Record<string, string>,
  customConfig?: Partial<PageConfig>
): PageConfig {
  return {
    navigationBarTitleText: getPageTitle(pagePath, pageTitles),
    enablePullDownRefresh: false,
    onReachBottomDistance: 50,
    ...customConfig
  }
}

/**
 * 生成组件配置对象。
 */
export function buildComponentConfig(
  userComponentConfig: Partial<ComponentConfig> | undefined,
  usingComponents: Record<string, string> = {},
  customConfig?: Partial<ComponentConfig>
): ComponentConfig {
  return {
    component: true,
    usingComponents,
    styleIsolation: userComponentConfig?.styleIsolation || 'isolated',
    ...customConfig,
    ...userComponentConfig
  }
}

/**
 * 获取 TabBar 页面。
 */
export function selectTabBarPages(pages: string[], userAppConfig: UserConfig['app']): string[] {
  const list = userAppConfig?.tabBar?.list
  if (!Array.isArray(list)) return []
  const routes = list.flatMap(item =>
    typeof item?.pagePath === 'string' && pages.includes(item.pagePath) ? [item.pagePath] : []
  )
  return [...new Set(routes)].slice(0, 5)
}

/**
 * 生成分包配置。
 */
export function buildSubpackages(
  pages: string[], configured: NonNullable<UserConfig['app']>['subpackages'] = [], mainPages: string[] = []
): NonNullable<AppConfig['subpackages']> {
  const packages = new Map(configured.map(pkg => [pkg.root, { ...pkg, pages: [...pkg.pages] }]))
  for (const page of pages) {
    const root = findSubpackageRoot(page, configured) ?? (mainPages.includes(page) ? undefined : page.split('/')[0])
    if (!root || root === 'pages' && !packages.has(root) || !page.startsWith(root + '/')) continue
    const pkg = packages.get(root) ?? { root, pages: [] }
    const route = page.slice(root.length + 1)
    if (!pkg.pages.includes(route)) pkg.pages.push(route)
    packages.set(root, pkg)
  }
  return [...packages.values()]
}

export function findSubpackageRoot(route: string, packages: readonly { root: string }[]): string | undefined {
  return packages.reduce<string | undefined>((root, pkg) =>
    route.startsWith(pkg.root + '/') && pkg.root.length > (root?.length ?? 0) ? pkg.root : root, undefined)
}

export function getIndependentRoot(route: string, app: UserConfig['app']): string | undefined {
  const packages = configuredSubpackages(app)
  const root = findSubpackageRoot(route, packages)
  return packages.find(pkg => pkg.root === root)?.independent ? root : undefined
}

export function isDeclaredPage(route: string, app: UserConfig['app']): boolean {
  return !!app?.pages?.includes(route) ||
    configuredSubpackages(app).some(pkg => pkg.pages.some(page => route === pkg.root + '/' + page))
}

export function readProjectAppConfig(input: string, config: NonNullable<UserConfig['app']>): UserConfig['app'] {
  const file = join(input, 'app.json')
  if (!existsSync(file)) return config
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as UserConfig['app']
  const packages = new Map(configuredSubpackages(manifest).map(pkg => [pkg.root, pkg]))
  for (const pkg of configuredSubpackages(config)) {
    const previous = packages.get(pkg.root)
    packages.set(pkg.root, { ...previous, ...pkg, pages: [...new Set([...(previous?.pages ?? []), ...pkg.pages])] })
  }
  const { subPackages: _subPackages, ...rest } = config
  return {
    ...rest,
    pages: [...new Set([...(manifest?.pages ?? []), ...(config.pages ?? [])])],
    ...(packages.size > 0 && { subpackages: [...packages.values()] })
  }
}

export function configuredSubpackages(app: UserConfig['app']): NonNullable<AppConfig['subpackages']> {
  const normalize = (pkg: NonNullable<AppConfig['subpackages']>[number]) => ({
    ...pkg, root: pkg.root.replace(/^(?:\.\/)+|\/+$/g, '')
  })
  const byRoot = new Map<string, { pkg: ReturnType<typeof normalize>; field: 'subpackages' | 'subPackages' }>()
  for (const field of ['subpackages', 'subPackages'] as const) {
    for (const entry of app?.[field] ?? []) {
      const pkg = normalize(entry)
      const existing = byRoot.get(pkg.root)
      if (!existing) {
        byRoot.set(pkg.root, { pkg, field })
        continue
      }
      if (isDeepStrictEqual(existing.pkg, pkg)) continue
      const fields = new Set([...Object.keys(existing.pkg), ...Object.keys(pkg)] as (keyof typeof pkg)[])
      const conflicts = [...fields].filter(field =>
        Object.hasOwn(existing.pkg, field) !== Object.hasOwn(pkg, field) || !isDeepStrictEqual(existing.pkg[field], pkg[field]))
      const location = existing.field === field ? field : `${existing.field} 和 ${field}`
      throw new Error(`分包 root "${pkg.root}" 在 ${location} 中的配置冲突：${conflicts.join(', ')}`)
    }
  }
  return [...byRoot.values()].map(({ pkg }) => pkg)
}

/**
 * 获取页面标题。
 */
export function getPageTitle(pagePath: string, pageTitles?: Record<string, string>): string {
  const pageName = pagePath.split('/').pop() || 'Page'

  return pageTitles?.[pageName.toLowerCase()] ||
    pageName.charAt(0).toUpperCase() + pageName.slice(1)
}

function buildTabBarItem(page: string, userTabBarConfig: NonNullable<NonNullable<UserConfig['app']>['tabBar']>, pageTitles?: Record<string, string>): TabBarItem {
  const userPageConfig = userTabBarConfig.list?.find(item => item?.pagePath === page)
  const tabBarItem: TabBarItem = {
    pagePath: page,
    text: userPageConfig?.text || getPageTitle(page, pageTitles)
  }

  if (userPageConfig?.iconPath) {
    tabBarItem.iconPath = userPageConfig.iconPath
  }
  if (userPageConfig?.selectedIconPath) {
    tabBarItem.selectedIconPath = userPageConfig.selectedIconPath
  }

  return tabBarItem
}
