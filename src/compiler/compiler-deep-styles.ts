import { dirname, resolve } from 'node:path'
import type { SFCStyleBlock } from '@vue/compiler-sfc'
import { parse, type HTMLElement } from 'node-html-parser'
import postcss from 'postcss'
import type { UserConfig } from '@/config/user-config.js'
import type { StyleTransformResult } from '@/transformer/index.js'
import type { CompileResult } from '@/types/index.js'
import { getOutputPath, logger, projectRelativePath, writeFile, type PathResolver } from '@/utils/index.js'
import { applyUserConfigToJson } from './compiler-config-utils.js'
import type { CompiledRuntimeRecord } from './compiler-runtime-utils.js'

export function collectDeepStyles(styles: SFCStyleBlock[], results: (StyleTransformResult | undefined)[]) {
  const deepStyles: NonNullable<CompiledRuntimeRecord['deepStyles']> = []
  styles.forEach((style, index) => {
    const result = results[index]
    const lines = [...style.content.matchAll(/:deep\s*\(/g)].map(match =>
      style.loc.start.line + style.content.slice(0, match.index).split('\n').length - 1)
    if (!result?.scopeId || !lines.length) return
    const scope = `.fmp-scope-${result.scopeId}`
    const isDeepSelector = (selector: string) => {
      const pos = selector.lastIndexOf(scope)
      if (pos === -1) return false
      const tail = selector.slice(pos + scope.length).replace(/\([^()]*\)/g, '')
      return /[\s>+~]/.test(tail)
    }
    postcss.parse(result.wxss).walkRules(rule => {
      for (const selector of rule.selectors) {
        if (isDeepSelector(selector)) deepStyles.push({ selector, line: lines.shift() ?? style.loc.start.line })
      }
    })
  })
  return deepStyles
}

function parseTemplate(content: string): HTMLElement {
  return parse(content, { blockTextElements: { wxs: true } })
}

function scopedMatch(root: HTMLElement, selector: string): HTMLElement[] {
  try {
    return root.querySelectorAll(selector.replace(/:{1,2}(?:hover|active|focus(?:-visible|-within)?|before|after)\b/g, ''))
  } catch {
    return []
  }
}

export async function refreshDeepStyles(
  pages: ReadonlyMap<string, CompiledRuntimeRecord>, components: ReadonlyMap<string, CompiledRuntimeRecord>,
  inputRoot: string, outputRoot: string, pathResolver: PathResolver, userConfig?: UserConfig,
  warnings?: CompileResult['warnings']
): Promise<void> {
  const records = new Map([...pages, ...components])
  const configs = new Map<string, Record<string, unknown>>()
  const shared = new Set<string>()
  const configFor = (file: string, record: CompiledRuntimeRecord) => {
    let config = configs.get(file)
    if (!config) {
      config = applyUserConfigToJson({ inputPath: file, defaultConfig: record.config, inputRoot, pathResolver, isPage: record.context.isPage, ...(userConfig && { userConfig }) })
      configs.set(file, config)
    }
    return config
  }
  for (const [parent, record] of records) {
    if (!record.deepStyles?.length || !record.renderedWxml) continue
    const root = parseTemplate(record.renderedWxml.content)
    const isPage = pages.has(parent)
    type Boundary = { tag: string; target: string; isolated: boolean }
    const owners = new Map<HTMLElement, Boundary[]>()
    const opaque = new Map<HTMLElement, Boundary>()
    const mount = (file: string, current: CompiledRuntimeRecord, tree: HTMLElement, parents: Boundary[], seen: Set<string>) => {
      const using = configFor(file, current).usingComponents as Record<string, string> | undefined
      const sites = Object.entries(using ?? {}).flatMap(([tag, path]) => tree.querySelectorAll(tag).map(host => ({ tag, path, host })))
      for (const { tag, path, host } of sites) {
        const target = (path.startsWith('/') ? resolve(inputRoot, '.' + path) : resolve(dirname(file), path))
          .replace(/(?:\.vue|\.js|\.ts)?$/, '.vue')
        if (seen.has(target)) continue
        const child = components.get(target)
        const override = userConfig?.components?.[projectRelativePath(inputRoot, target).replace(/\\/g, '/').replace(/\.vue$/, '')]
        const boundary = { tag, target, isolated: override?.styleIsolation === 'isolated' || override?.options?.styleIsolation === 'isolated' }
        if (!child?.renderedWxml) {
          if (!parents.length) opaque.set(host, boundary)
          continue
        }
        const body = parseTemplate(child.renderedWxml.content)
        const chain = [...parents, boundary]
        for (const node of body.querySelectorAll('*')) owners.set(node, chain)
        if (isPage) mount(target, child, body, chain, new Set([...seen, target]))
        body.children.forEach(node => host.appendChild(node))
      }
    }
    mount(parent, record, root, [], new Set([parent]))
    const blocked = new Map<number, Set<string>>()
    for (const { selector, line } of record.deepStyles) {
      const tags = blocked.get(line) ?? new Set<string>()
      for (const node of scopedMatch(root, selector)) {
        const chain = owners.get(node)
        if (!chain) continue
        const isolated = chain.find(boundary => boundary.isolated)
        if (!isPage || isolated) tags.add((isolated ?? chain[0]!).tag)
        else chain.forEach(({ target }) => shared.add(target))
      }
      const anchor = selector.match(/^(.*?\.fmp-scope-[\w-]+)/)?.[1]
      if (anchor && opaque.size) {
        for (const match of scopedMatch(root, anchor)) {
          for (const [host, { tag }] of opaque) {
            if (match === host || match.querySelectorAll(tag).includes(host)) tags.add(tag)
          }
        }
      }
      if (tags.size) blocked.set(line, tags)
    }
    for (const [line, tags] of blocked) {
      const message = isPage
        ? `样式限制: :deep() 无法穿透未由编译器控制或显式隔离的原生组件：${[...tags].join('、')}`
        : `样式限制: 组件中的 :deep() 无法穿透原生子组件：${[...tags].join('、')}；请使用子组件公开的样式接口或将规则放到页面中`
      warnings?.push({ file: record.context.filename, line, message })
      logger.warn(`${record.context.filename}:${line}: ${message}`)
    }
  }
  await Promise.all([...components].map(async ([file, record]) => {
    const open = shared.has(file)
    if (open === Boolean(record.deepStyleApplied)) return
    const config = configFor(file, record)
    const json = open && config.styleIsolation === 'isolated' ? { ...config, styleIsolation: 'apply-shared' } : config
    await writeFile(getOutputPath(file, inputRoot, outputRoot).replace(/\.vue$/, '.json'), JSON.stringify(json, null, 2))
    record.deepStyleApplied = open
  }))
}
