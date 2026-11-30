import { dirname, relative, resolve } from 'node:path'
import type { UserConfig } from '@/config/user-config.js'
import type { CompileResult } from '@/types/index.js'
import { getOutputPath, logger, writeFile, type PathResolver } from '@/utils/index.js'
import { applyUserConfigToJson } from './compiler-config-utils.js'
import type { CompiledRuntimeRecord } from './compiler-runtime-utils.js'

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
    if (!record.deepStyleLines?.length) continue
    const visited = new Set([parent])
    const blocked = new Set<string>()
    const visit = (file: string, current: CompiledRuntimeRecord) => {
      const using = configFor(file, current).usingComponents as Record<string, string> | undefined
      for (const [tag, path] of Object.entries(using ?? {})) {
        const target = (path.startsWith('/') ? resolve(inputRoot, '.' + path) : resolve(dirname(file), path))
          .replace(/(?:\.vue|\.js|\.ts)?$/, '.vue')
        const child = components.get(target)
        const override = userConfig?.components?.[relative(inputRoot, target).replace(/\\/g, '/').replace(/\.vue$/, '')]
        if (!child || override?.styleIsolation === 'isolated' || override?.options?.styleIsolation === 'isolated') {
          blocked.add(tag)
        } else if (!visited.has(target)) {
          visited.add(target)
          shared.add(target)
          visit(target, child)
        }
      }
    }
    visit(parent, record)
    if (blocked.size) {
      const message = `样式限制: :deep() 无法穿透未由编译器控制或显式隔离的原生组件：${[...blocked].join('、')}`
      for (const line of record.deepStyleLines) {
        warnings?.push({ file: record.context.filename, line, message })
        logger.warn(`${record.context.filename}:${line}: ${message}`)
      }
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
