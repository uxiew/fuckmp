import { isAbsolute, relative } from 'node:path'
import type { UserConfig } from '@/config/user-config.js'
import { buildSubpackages, configuredSubpackages, findSubpackageRoot, isDeclaredPage } from '@/generator/config-generator-utils.js'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import { toKebabCase } from '@/transformer/vue-template-node-basic-utils.js'
import type { TransformContext } from '@/types/index.js'
import { scanVueFiles } from '@/utils/index.js'

export const asyncComponentPlaceholders = new WeakMap<TransformContext, Record<string, string>>()

export async function registerCrossPackageComponent(context: TransformContext, input: string, output: string,
  target: { target: string; isPackage: boolean } | undefined, name: string, line: number,
  app: UserConfig['app'], localComponents: ReadonlySet<string>, asyncLoader: boolean): Promise<boolean> {
  const fail = (reason: string): never => {
    throw new NativeFunctionCodegenError(line,
      `原生 ${asyncLoader ? 'defineAsyncComponent' : '静态组件导入'} 无法注册 <${name}>：${reason}；请将组件移至当前包，或改用普通分包中的本地 .vue 组件`, context.filename)
  }
  if (!target || target.isPackage) return asyncLoader ? fail('找不到可静态注册的项目内组件') : false
  const route = (file: string) => relative(input, file).replaceAll('\\', '/').replace(/\.vue$/, '')
  const destination = route(target.target)
  if (destination.startsWith('../') || isAbsolute(destination)) return fail('组件位于项目源码目录之外')
  const caller = route(output)
  const configured = configuredSubpackages(app)
  let packages = configured
  if (![caller, destination].every(file => findSubpackageRoot(file, configured) || file.startsWith('pages/'))) {
    const pages = (await scanVueFiles(input)).filter(file => !localComponents.has(file))
      .map(route).filter(file => file.includes('/pages/') || file.startsWith('pages/') || isDeclaredPage(file, app))
    packages = buildSubpackages(pages, configured, app?.pages)
  }
  const from = packages.find(pkg => pkg.root === findSubpackageRoot(caller, packages))
  const to = packages.find(pkg => pkg.root === findSubpackageRoot(destination, packages))
  if (from?.root === to?.root) return false
  if (!asyncLoader && from?.independent) return false
  if (from?.independent || to?.independent) return fail('独立分包不能使用此跨包引用')
  if (!to) return false
  const placeholders = asyncComponentPlaceholders.get(context) ?? Object.create(null)
  placeholders[toKebabCase(name)] = 'view'
  asyncComponentPlaceholders.set(context, placeholders)
  return true
}
