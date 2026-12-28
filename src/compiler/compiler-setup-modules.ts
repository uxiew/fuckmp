import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, extname, resolve } from 'node:path'
import { build, type BuildFailure, type Plugin } from 'esbuild'
import { projectPath, projectRelativePath, writeFile } from '@/utils/index.js'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import type { SetupModuleImports } from '@/parser/script-setup-modules.js'
import type { CompiledRuntimeRecord } from './compiler-runtime-utils.js'
import { isSerializableJson, readSerializableExports } from './compiler-serializable-exports.js'
import { isVueSetupDependency, separateMixedSetupExports } from './compiler-mixed-setup-exports.js'

const moduleDirectory = '__fmp_setup'
const resolving = Symbol('resolve setup module')
const setupExtensions = ['.tsx', '.ts', '.jsx', '.js', '.css', '.json']
const moduleName = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 24) + '.js'

export async function emitSetupModules(
  { bindings, identifier }: SetupModuleImports, importer: string, destination: string, output: string, scriptStart: number,
  independentRoot?: string, trackDependency?: (file: string, missing?: boolean) => void, inputRoot = process.cwd()
): Promise<CompiledRuntimeRecord['setupModule']> {
  const sourceRoot = resolve(inputRoot)
  const sourceId = (file: string) => projectRelativePath(sourceRoot, file).replace(/\\/g, '/')
  const moduleSources = new Map<string, string>()
  const files = new Map<string, string>()
  const locations = new Map<string, number>()
  const requestedExports = new Map<string, Set<string | undefined>>()
  const mixedErrors = new Map<string, unknown>()
  const jsonExports = new Map<string, Promise<{ value: unknown; keys: string[] }>>()
  const jsExports = new Map<string, Promise<Set<string>>>()
  const readJsonExports = (source: string) => {
    let keys = jsonExports.get(source)
    if (!keys) jsonExports.set(source, keys = readJsonModule(source))
    return keys
  }
  const entryImports = new Map(bindings.map((binding, index) => [`fmp-setup:${index}`, binding]))
  const linker: Plugin = {
    name: 'native-setup-modules',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, async args => {
        if (args.kind === 'entry-point' || args.pluginData === resolving) return
        const binding = args.importer === '<stdin>' ? entryImports.get(args.path) : undefined
        const request = binding?.source ?? args.path
        if (isVueSetupDependency(request)) {
          return { errors: [{ text: `原生 setup 工具模块不能依赖 Vue (${request})`, detail: '请将 Vue API 移到 <script setup> 或可静态展开的 composable' }] }
        }
        const resolveDir = binding?.importer ? dirname(binding.importer) : args.resolveDir
        const resolved = await builder.resolve(request, {
          kind: args.kind, importer: binding?.importer ?? args.importer,
          resolveDir, pluginData: resolving
        })
        if (resolved.errors.length) {
          if (trackDependency && /^\.\.?[/\\]/.test(request)) {
            for (const candidate of unresolvedSetupCandidates(resolve(resolveDir, request))) {
              if (!statSync(candidate, { throwIfNoEntry: false })?.isFile()) trackDependency(candidate, true)
            }
          }
          return { errors: resolved.errors }
        }
        if (/\.vue$/i.test(resolved.path)) {
          return { errors: [{ text: `setup 工具模块不能转出或加载 Vue 组件 (${request})`, detail: '请直接导入 .vue 组件，并从不含组件的模块导入工具函数' }] }
        }
        if (resolved.namespace !== 'file' || resolved.external || resolved.suffix || /(^|[/\\])node_modules[/\\](vue|@vue)[/\\]/.test(resolved.path) ||
          !/\.(?:[cm]?[jt]s|jsx|tsx|json)$/.test(resolved.path)) {
          return { errors: [{ text: `不能生成原生 JavaScript 模块: ${request}` }] }
        }
        trackDependency?.(resolved.path)
        if (resolved.path.endsWith('.json') && binding?.imported !== undefined && binding.imported !== 'default') {
          const { keys } = await readJsonExports(resolved.path)
          if (!keys.includes(binding.imported)) return { errors: [{
            text: `JSON 模块 ${request} 没有命名导出 ${JSON.stringify(binding.imported)}`,
            detail: '请检查 JSON 顶层键名，或改用默认导入'
          }] }
        }
        if (binding?.templateLine !== undefined && !await canExposeTemplateImport(resolved.path, binding.imported)) {
          return { errors: [{
            text: `原生模板无法读取导入值 ${binding.local}：不能静态确认其可序列化`,
            detail: { templateLine: binding.templateLine }
          }] }
        }
        if (binding?.validateOnly) return { path: resolved.path, external: true, sideEffects: false }
        const exports = requestedExports.get(resolved.path) ?? new Set()
        exports.add(binding?.imported)
        requestedExports.set(resolved.path, exports)
        if (!locations.has(resolved.path)) {
          const line = binding?.line ?? locations.get(args.importer) ?? bindings[0]!.line
          locations.set(resolved.path, line)
          moduleSources.set(resolved.path, moduleName(sourceId(resolved.path)))
        }
        return { path: './' + moduleSources.get(resolved.path)!, external: true }
      })
    }
  }

  async function canExposeTemplateImport(source: string, name: string | undefined): Promise<boolean> {
    if (name === undefined) return false
    if (source.endsWith('.json')) {
      const { value, keys } = await readJsonExports(source)
      return name === 'default' ? isSerializableJson(value) :
        keys.includes(name) && isSerializableJson((value as Record<string, unknown>)[name])
    }
    let exports = jsExports.get(source)
    if (!exports) jsExports.set(source, exports = readSerializableExports(source))
    return (await exports).has(name)
  }
  const entrySource = [...entryImports].map(([specifier, { local, imported }]) => local === undefined ? `import "${specifier}"`
    : imported === undefined ? `export * as ${local} from "${specifier}"`
      : `export { ${JSON.stringify(imported)} as ${local} } from "${specifier}"`).join('\n')
  const options = { bundle: true, write: false, format: 'cjs', platform: 'browser', logLevel: 'silent', absWorkingDir: sourceRoot,
    resolveExtensions: setupExtensions, plugins: [linker] as Plugin[] } as const
  const entryFile = moduleName('entry:' + sourceId(destination))
  let line = bindings[0]!.line
  try {
    const entry = await build({ ...options, stdin: { contents: entrySource, resolveDir: dirname(importer) } })
    files.set(entryFile, entry.outputFiles[0]!.text)
    for (const [source, file] of moduleSources) {
      line = locations.get(source)!
      const built = source.endsWith('.json')
        ? await build({ ...options, plugins: [], stdin: {
          contents: jsonModuleSource(source, (await readJsonExports(source)).keys),
          resolveDir: dirname(source)
        } })
        : await buildScriptModule(source)
      files.set(file, built.outputFiles[0]!.text)
    }
    for (const [source, error] of mixedErrors) {
      if (requestedExports.get(source)?.has(undefined)) {
        line = locations.get(source)!
        throw error
      }
    }
  } catch (error) {
    const diagnostic = (error as Partial<BuildFailure>).errors?.[0]
    const detail = diagnostic?.detail as { templateLine?: number } | undefined
    if (detail?.templateLine !== undefined) {
      throw new NativeFunctionCodegenError(detail.templateLine,
        `${diagnostic!.text}；请在 <script setup> 中提取可序列化的数据，再在模板中读取`, importer, error)
    }
    if (diagnostic?.location?.file === '<stdin>') line = bindings[diagnostic.location.line - 1]?.line ?? line
    const location = diagnostic?.location
    const origin = location?.file && location.file !== '<stdin>' ? ` (${projectPath(sourceRoot, resolve(sourceRoot, location.file))}:${location.line})` : ''
    const alternative = typeof diagnostic?.detail === 'string' ? diagnostic.detail : '请改用可在小程序运行的 JavaScript/TypeScript 模块'
    throw new NativeFunctionCodegenError(scriptStart + line - 1,
      `setup 导入不能生成原生模块：${diagnostic?.text ?? String(error)}${origin}；${alternative}`, importer, error)
  }

  if (bindings.every(binding => binding.validateOnly)) return undefined
  const directory = independentRoot ? `${independentRoot}/${moduleDirectory}` : moduleDirectory
  await Promise.all([...files].map(([file, content]) => writeFile(resolve(output, directory, file), content)))
  return { file: `${directory}/${entryFile}`, identifier, outputSource: destination, dependencies: [...moduleSources.keys()] }

  async function buildScriptModule(source: string) {
    try {
      return await build({ ...options, entryPoints: [source] })
    } catch (error) {
      const diagnostic = (error as Partial<BuildFailure>).errors?.[0]
      if (!diagnostic?.text.startsWith('原生 setup 工具模块不能依赖 Vue') ||
          requestedExports.get(source)?.has(undefined)) throw error
      const mixed = separateMixedSetupExports(await readFile(source, 'utf8'))
      if (!mixed) throw error
      const alternative = '请将纯工具函数移到不依赖 Vue 的独立模块，并在 <script setup> 顶层调用 composable'
      const mixedError = { errors: [{ ...diagnostic,
        text: 'setup 模块同时导出 composable 和工具，无法在不依赖 Vue 的情况下分离所需导出', detail: alternative }] }
      const requested = requestedExports.get(source)
      if (!requested || [...requested].some(name => name === undefined || !mixed.plain.includes(name))) throw mixedError
      const projection: Plugin = {
        name: 'native-mixed-setup-exports',
        setup(builder) {
          builder.onResolve({ filter: /^fmp-mixed-source$/ }, () => ({ path: source }))
          builder.onResolve({ filter: /^(?:vue(?:$|\/)|@vue\/)/ }, args => args.importer === source && args.kind === 'import-statement'
            ? { path: args.path, external: true, sideEffects: false } : undefined)
        }
      }
      let result
      try {
        result = await build({ ...options, plugins: [projection, linker], metafile: true, stdin: {
          contents: `export { ${mixed.plain.map(name => JSON.stringify(name)).join(', ')} } from "fmp-mixed-source"`,
          resolveDir: dirname(source)
        } })
      } catch {
        throw mixedError
      }
      if (Object.values(result.metafile.outputs).some(output => output.imports.some(entry => isVueSetupDependency(entry.path)))) throw mixedError
      mixedErrors.set(source, mixedError)
      return result
    }
  }
}

function unresolvedSetupCandidates(path: string): string[] {
  const ext = extname(path)
  const substitute = ext === '.js' || ext === '.jsx' ? ['.ts', '.tsx'] : ext === '.mjs' ? ['.mts'] : ext === '.cjs' ? ['.cts'] : []
  return [path, resolve(path, 'package.json'), ...substitute.map(extension => path.slice(0, -ext.length) + extension),
    ...setupExtensions.filter(extension => extension !== '.css').flatMap(extension => [path + extension, resolve(path, 'index' + extension)])]
}

async function readJsonModule(source: string): Promise<{ value: unknown; keys: string[] }> {
  const json: unknown = JSON.parse(await readFile(source, 'utf8'))
  const keys = json && typeof json === 'object' && !Array.isArray(json)
    ? Object.keys(json).filter(key => key !== 'default' && key !== '__esModule') : []
  return { value: json, keys }
}

function jsonModuleSource(source: string, keys: string[]): string {
  const named = keys.map((key, index) =>
    `const entry${index} = data[${JSON.stringify(key)}]; export { entry${index} as ${JSON.stringify(key)} };`)
  return [`import data from ${JSON.stringify(source)}; export default data;`, ...named].join('\n')
}
