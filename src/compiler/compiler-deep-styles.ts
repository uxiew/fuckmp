import { dirname, relative, resolve } from 'node:path'
import type { SFCStyleBlock } from '@vue/compiler-sfc'
import { parse, type HTMLElement } from 'node-html-parser'
import postcss from 'postcss'
import type { UserConfig } from '@/config/user-config.js'
import type { StyleTransformResult } from '@/transformer/index.js'
import type { CompileResult } from '@/types/index.js'
import { getOutputPath, logger, writeFile, type PathResolver } from '@/utils/index.js'
import { applyUserConfigToJson } from './compiler-config-utils.js'
import type { CompiledRuntimeRecord } from './compiler-runtime-utils.js'

export function collectDeepStyles(styles: SFCStyleBlock[], results: (StyleTransformResult | undefined)[]) {
  const deepStyles: NonNullable<CompiledRuntimeRecord['deepStyles']> = []
  styles.forEach((style, index) => {
    const result = results[index]
    if (!result?.scopeId || !result.wxss.includes('.fmp-scope-')) return
    const lines = [...style.content.matchAll(/:deep\s*\(/g)].map(match =>
      style.loc.start.line + style.content.slice(0, match.index).split('\n').length - 1)
    const scope = `.fmp-scope-${result.scopeId}`
    postcss.parse(result.wxss).walkRules(rule => {
      for (const selector of rule.selectors) {
        if (selector.includes(scope)) deepStyles.push({ selector, line: lines.shift() ?? style.loc.start.line })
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
      config = applyUserConfigToJson({ inputPath: file, defaultConfig: record.config, inputRoot, pathResolver, ...(userConfig && { userConfig }) })
      configs.set(file, config)
    }
    return config
  }
  for (const [parent, record] of records) {
    if (!record.deepStyles?.length || !record.renderedWxml) continue
    const root = parseTemplate(record.renderedWxml.content)
    const using = configFor(parent, record).usingComponents as Record<string, string> | undefined
    const blocked = new Map<number, Set<string>>()
    for (const [tag, path] of Object.entries(using ?? {})) {
      const target = (path.startsWith('/') ? resolve(inputRoot, '.' + path) : resolve(dirname(parent), path))
        .replace(/(?:\.vue|\.js|\.ts)?$/, '.vue')
      const child = components.get(target)
      const override = userConfig?.components?.[relative(inputRoot, target).replace(/\\/g, '/').replace(/\.vue$/, '')]
      for (const host of root.querySelectorAll(tag)) {
        if (target === parent) continue
        const body = child?.renderedWxml && parseTemplate(child.renderedWxml.content)
        const nodes = body?.children ?? []
        const inserted = new Set(body?.querySelectorAll('*'))
        nodes.forEach(node => host.appendChild(node))
        for (const { selector, line } of record.deepStyles) {
          const anchor = selector.match(/^(.*?\.fmp-scope-[\w-]+)/)?.[1]
          const couldReachHost = anchor && scopedMatch(root, anchor).some(match => match === host || match.querySelectorAll(tag).includes(host))
          const matches = body ? scopedMatch(root, selector).some(node => inserted.has(node)) : couldReachHost
          if (!matches) continue
          if (child && override?.styleIsolation !== 'isolated' && override?.options?.styleIsolation !== 'isolated') {
            shared.add(target)
          } else {
            const tags = blocked.get(line) ?? new Set<string>()
            blocked.set(line, tags.add(tag))
          }
        }
        nodes.forEach(node => host.removeChild(node))
      }
    }
    for (const [line, tags] of blocked) {
      const message = `样式限制: :deep() 无法穿透未由编译器控制或显式隔离的原生组件：${[...tags].join('、')}`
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
