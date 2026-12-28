import { isAbsolute, resolve } from 'node:path'
import type { UserConfig } from '@/config/user-config.js'
import { buildSubpackages, configuredSubpackages, findSubpackageRoot, isDeclaredPage } from '@/generator/config-generator-utils.js'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import { toKebabCase } from '@/transformer/vue-template-node-basic-utils.js'
import { nativeComponentPlaceholders } from '@/transformer/vue-template-refs.js'
import type { TransformContext } from '@/types/index.js'
import { canonicalPath, projectRelativePath, scanVueFiles } from '@/utils/index.js'
import { InlineSfcError } from './compiler-result-utils.js'
import type { CompiledRuntimeRecord } from './compiler-runtime-utils.js'

const defaultPlaceholders = new WeakMap<TransformContext, Array<{ file: string; line: number }>>()

export function validateDefaultPlaceholderCycles(
  records: ReadonlyMap<string, CompiledRuntimeRecord>
): void {
  for (const [caller, { context }] of records) {
    for (const { file, line } of defaultPlaceholders.get(context) ?? []) {
      const seen = new Set<string>()
      const pending = [file]
      while (pending.length) {
        const next = pending.pop()!
        if (next === caller) throw new InlineSfcError(context.filename, line,
          'crossPackagePlaceholder 不能间接引用自身；请移除占位组件到调用方的组件引用，或使用不同的占位组件')
        if (seen.has(next)) continue
        seen.add(next)
        for (const child of records.get(next)?.context.components.values() ?? []) pending.push(child)
      }
    }
  }
}

export async function resolveCrossPackagePlaceholder(
  input: string, importer: string, line: number, explicit: string | undefined, configured: unknown,
  resolveImport: (source: string) => { target: string; isPackage: boolean } | undefined,
  isInline: (target: string) => Promise<boolean>
): Promise<string | undefined> {
  if (!explicit && configured === undefined) return
  const source = explicit ?? (typeof configured === 'string' && configured.endsWith('.vue') ? resolve(input, configured) : undefined)
  const loading = source && resolveImport(source)
  if (!loading || loading.isPackage || await isInline(loading.target)) {
    throw new InlineSfcError(importer, line, `${explicit ? 'loadingComponent' : 'crossPackagePlaceholder'} 必须是项目内的原生 .vue 组件（不能内联）`)
  }
  return loading.target
}

export async function registerCrossPackageComponent(context: TransformContext, input: string, output: string,
  target: { target: string; isPackage: boolean } | undefined, name: string, line: number,
  app: UserConfig['app'], localComponents: ReadonlySet<string>, asyncLoader: boolean,
  explicitPlaceholder: boolean, resolvePlaceholder: () => Promise<string | undefined>): Promise<boolean> {
  const fail = (reason: string): never => {
    throw new NativeFunctionCodegenError(line,
      `原生 ${asyncLoader ? 'defineAsyncComponent' : '静态组件导入'} 无法注册 <${name}>：${reason}；请将组件移至当前包，或改用普通分包中的本地 .vue 组件`, context.filename)
  }
  if (!target || target.isPackage) return asyncLoader ? fail('找不到可静态注册的项目内组件') : false
  const route = (file: string) => projectRelativePath(input, file).replaceAll('\\', '/').replace(/\.vue$/, '')
  const destination = route(target.target)
  if (destination.startsWith('../') || isAbsolute(destination)) return fail('组件位于项目源码目录之外')
  const caller = route(output)
  const configured = configuredSubpackages(app)
  const inferPackages = async () => {
    const pages = (await scanVueFiles(input)).filter(file => !localComponents.has(canonicalPath(file)))
      .map(route).filter(file => file.includes('/pages/') || file.startsWith('pages/') || isDeclaredPage(file, app))
    return buildSubpackages(pages, configured, app?.pages)
  }
  const knownPackages = [caller, destination].every(file => findSubpackageRoot(file, configured) || file.startsWith('pages/'))
  const packages = knownPackages ? configured : await inferPackages()
  const from = packages.find(pkg => pkg.root === findSubpackageRoot(caller, packages))
  const to = packages.find(pkg => pkg.root === findSubpackageRoot(destination, packages))
  if (from?.root === to?.root || !to) {
    if (explicitPlaceholder) return fail('loadingComponent 只能映射到跨普通分包的原生占位')
    if (from?.root === to?.root) return false
  }
  if (!asyncLoader && from?.independent) return false
  if (from?.independent || to?.independent) return fail('独立分包不能使用此跨包引用')
  if (!to) return false
  const loading = await resolvePlaceholder()
  let tag = 'view'
  if (loading) {
    const loadingRoute = route(loading)
    const outsideProject = loadingRoute.startsWith('../') || isAbsolute(loadingRoute) || isDeclaredPage(loadingRoute, app)
    if (explicitPlaceholder) {
      if (loadingRoute === caller) return fail('loadingComponent 不能指向调用方组件自身')
      const loadingRoot = findSubpackageRoot(loadingRoute, packages)
      if (outsideProject || loadingRoot && loadingRoot !== from?.root) {
        return fail('loadingComponent 必须是主包或调用方所在包内的原生组件')
      }
    } else {
      if (loadingRoute === caller) return fail('crossPackagePlaceholder 不能作为自身的占位组件')
      if (outsideProject || findSubpackageRoot(loadingRoute, packages) ||
        knownPackages && !loadingRoute.startsWith('pages/') && findSubpackageRoot(loadingRoute, await inferPackages())) {
        return fail('crossPackagePlaceholder 必须是主包内的原生组件')
      }
      const sites = defaultPlaceholders.get(context) ?? []
      sites.push({ file: loading, line })
      defaultPlaceholders.set(context, sites)
    }
    tag = 'fmp-package-placeholder-' + toKebabCase(name)
    context.components.set(tag, loading)
  }
  const placeholders = nativeComponentPlaceholders.get(context) ?? Object.create(null)
  placeholders[toKebabCase(name)] = { tag, route: destination }
  nativeComponentPlaceholders.set(context, placeholders)
  return true
}
