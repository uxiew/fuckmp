import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parse } from '@vue/compiler-sfc'
import { canonicalPath, parseScript, projectRelativePath, readFile, type PathResolver } from '@/utils/index.js'
import type { UserConfig } from '@/config/user-config.js'
import { isDeclaredPage } from '@/generator/config-generator-utils.js'
import { lowerNativeAsyncComponents } from '@/parser/script-native-async-component.js'

export async function collectLocalComponents(
  files: string[], input: string, config: UserConfig, resolver: PathResolver, app: UserConfig['app']
): Promise<Set<string>> {
  const components = new Set<string>()
  const candidates = new Set(files.filter(file => {
    const route = projectRelativePath(input, file).replace(/\\/g, '/').replace(/\.vue$/, '')
    return `/${route}`.includes('/pages/') &&
      !config.pages?.[route] && !isDeclaredPage(route, app)
  }).map(file => canonicalPath(file)))
  if (typeof config.crossPackagePlaceholder === 'string') {
    const target = canonicalPath(resolve(input, config.crossPackagePlaceholder))
    if (candidates.has(target)) components.add(target)
  }
  if (!candidates.size) return components
  await Promise.all(files.map(async filename => {
    try {
      const { descriptor } = parse(await readFile(filename), { filename })
      for (const block of [descriptor.script, descriptor.scriptSetup]) {
        if (!block) continue
        const script = parseScript(block.content)
        lowerNativeAsyncComponents(script, filename)
        for (const stmt of script.program.body) {
          if (stmt.type !== 'ImportDeclaration' || stmt.importKind === 'type' ||
              !stmt.specifiers.some(spec => spec.type === 'ImportDefaultSpecifier')) continue
          const source = stmt.source.value
          if (!source.endsWith('.vue')) continue
          const file = source.startsWith('.') ? resolve(dirname(filename), source) : resolver.resolveAlias(source)
          if (!file || !existsSync(file)) continue
          const target = canonicalPath(file)
          if (target !== canonicalPath(filename) && candidates.has(target)) components.add(target)
        }
      }
    } catch {
      // The normal compilation step reports malformed or unreadable sources.
    }
  }))
  return components
}
