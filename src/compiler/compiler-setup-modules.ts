import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { build, type BuildFailure, type Plugin } from 'esbuild'
import { writeFile } from '@/utils/index.js'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import type { SetupModuleImports } from '@/parser/script-setup-modules.js'
import type { CompiledRuntimeRecord } from './compiler-runtime-utils.js'

const moduleDirectory = '__fmp_setup'
const resolving = Symbol('resolve setup module')
const moduleName = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 24) + '.js'

export async function emitSetupModules(
  { bindings, identifier }: SetupModuleImports, importer: string, destination: string, output: string, scriptStart: number,
  independentRoot?: string
): Promise<NonNullable<CompiledRuntimeRecord['setupModule']>> {
  const moduleSources = new Map<string, string>()
  const files = new Map<string, string>()
  const locations = new Map<string, number>()
  const linker: Plugin = {
    name: 'native-setup-modules',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, async args => {
        if (args.kind === 'entry-point' || args.pluginData === resolving) return
        const resolved = await builder.resolve(args.path, {
          kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, pluginData: resolving
        })
        if (resolved.errors.length) return { errors: resolved.errors }
        if (resolved.namespace !== 'file' || resolved.external || resolved.suffix || /(^|[/\\])node_modules[/\\](vue|@vue)[/\\]/.test(resolved.path) ||
          !/\.(?:[cm]?[jt]s|jsx|tsx|json)$/.test(resolved.path)) {
          return { errors: [{ text: `不能生成原生 JavaScript 模块: ${args.path}` }] }
        }
        if (!locations.has(resolved.path)) {
          const line = locations.get(args.importer) ?? bindings.find(binding => binding.source === args.path)?.line ?? bindings[0]!.line
          locations.set(resolved.path, line)
          moduleSources.set(resolved.path, moduleName(resolved.path))
        }
        return { path: './' + moduleSources.get(resolved.path)!, external: true }
      })
    }
  }
  const entrySource = bindings.map(({ local, imported, source }) => local === undefined ? `import ${JSON.stringify(source)}`
    : imported === undefined
    ? `export * as ${local} from ${JSON.stringify(source)}`
    : `export { ${JSON.stringify(imported)} as ${local} } from ${JSON.stringify(source)}`).join('\n')
  const options = { bundle: true, write: false, format: 'cjs', platform: 'browser', logLevel: 'silent',
    plugins: [linker] as Plugin[] } as const
  const entryFile = moduleName('entry:' + destination)
  let line = bindings[0]!.line
  try {
    const entry = await build({ ...options, stdin: { contents: entrySource, resolveDir: dirname(importer) } })
    files.set(entryFile, entry.outputFiles[0]!.text)
    for (const [source, file] of moduleSources) {
      line = locations.get(source)!
      const built = source.endsWith('.json')
        ? await build({ ...options, plugins: [], stdin: {
          contents: `export { default } from ${JSON.stringify(source)}; export * from ${JSON.stringify(source)};`,
          resolveDir: dirname(source)
        } })
        : await build({ ...options, entryPoints: [source] })
      files.set(file, built.outputFiles[0]!.text)
    }
  } catch (error) {
    const diagnostic = (error as Partial<BuildFailure>).errors?.[0]
    if (diagnostic?.location?.file === '<stdin>') line = bindings[diagnostic.location.line - 1]?.line ?? line
    throw new NativeFunctionCodegenError(scriptStart + line - 1,
      `setup 导入不能生成原生模块：${diagnostic?.text ?? String(error)}；请改用可在小程序运行的 JavaScript/TypeScript 模块`, importer, error)
  }

  const directory = independentRoot ? `${independentRoot}/${moduleDirectory}` : moduleDirectory
  await Promise.all([...files].map(([file, content]) => writeFile(resolve(output, directory, file), content)))
  return { file: `${directory}/${entryFile}`, identifier, outputSource: destination, dependencies: [...moduleSources.keys()] }
}
