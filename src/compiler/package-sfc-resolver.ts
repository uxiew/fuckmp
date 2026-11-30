import { parse } from '@babel/parser'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const conditions = new Set(['fuckmp', 'miniprogram', 'vue', 'import', 'node', 'default'])
const packageSource = /^(?![.~#/])(@[^/]+\/[^/]+|[^/@][^/]*)(?:\/(.+))?$/

function findPackage(source: string, importer: string): { root: string; subpath: string | undefined } | undefined {
  const match = packageSource.exec(source)
  if (!match || isAbsolute(source)) return undefined
  const name = match[1]!
  const root = createRequire(importer).resolve.paths(name)
    ?.map(path => join(path, name))
    .find(path => existsSync(join(path, 'package.json')))
  return root ? { root, subpath: match[2] } : undefined
}

export class PackageSfcResolver {
  private readonly manifests = new Map<string, Record<string, unknown>>()
  private readonly modules = new Map<string, ReturnType<typeof parse>>()

  resolve(source: string, binding: string, importer: string, seen = new Set<string>()): string | undefined {
    const found = findPackage(source, importer)
    if (!found) return undefined
    const { root, subpath } = found
    const manifestPath = join(root, 'package.json')
    let manifest = this.manifests.get(manifestPath)
    if (!manifest) {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
      this.manifests.set(manifestPath, manifest)
    }
    const entry = Object.hasOwn(manifest, 'exports')
      ? packageExport(manifest.exports, subpath ? './' + subpath : '.')
      : subpath ?? [manifest.vue, manifest.module, manifest.main, 'index.js'].find(value => typeof value === 'string')
    if (typeof entry !== 'string' || Object.hasOwn(manifest, 'exports') && !entry.startsWith('./')) return undefined
    const file = resolve(root, entry)
    const inside = relative(root, file)
    if (inside.startsWith('..' + sep) || isAbsolute(inside) || inside.split(sep).includes('node_modules')) return undefined
    return this.trace(file, binding, seen)
  }

  hasPackage(source: string, importer: string): boolean {
    return findPackage(source, importer) !== undefined
  }

  private trace(path: string, binding: string, seen: Set<string>): string | undefined {
    if (path.endsWith('.vue')) {
      return binding === 'default' && existsSync(path) ? realpathSync(path) : undefined
    }
    const file = [path, ...['.js', '.mjs', '.ts', '.mts', '/index.js', '/index.ts'].map(ext => path + ext)]
      .find(candidate => /\.(?:[mc]?js|[mc]?ts|tsx|jsx)$/.test(candidate) && existsSync(candidate))
    if (!file) return undefined
    const key = realpathSync(file) + ':' + binding
    if (seen.has(key)) return undefined
    seen.add(key)
    let ast = this.modules.get(file)
    if (!ast) {
      try {
        ast = parse(readFileSync(file, 'utf8'), { sourceType: 'unambiguous', plugins: ['typescript', 'jsx'] })
      } catch {
        return undefined
      }
      this.modules.set(file, ast)
    }
    const follow = (source: string, imported: string) => source.startsWith('.')
      ? this.trace(resolve(dirname(file), source), imported, seen)
      : this.resolve(source, imported, file, seen)
    const body = ast.program.body
    let local: string | undefined
    for (const statement of body) {
      if (statement.type === 'ExportDefaultDeclaration' && binding === 'default' && statement.declaration.type === 'Identifier') {
        local = statement.declaration.name
      }
      if (statement.type !== 'ExportNamedDeclaration' || statement.exportKind === 'type') continue
      for (const spec of statement.specifiers) {
        if (spec.type !== 'ExportSpecifier' || spec.exportKind === 'type') continue
        if ((spec.exported.type === 'Identifier' ? spec.exported.name : spec.exported.value) !== binding) continue
        if (statement.source) return follow(statement.source.value, spec.local.name)
        local = spec.local.name
      }
      if (statement.declaration?.type === 'VariableDeclaration' &&
        statement.declaration.declarations.some(decl => decl.id.type === 'Identifier' && decl.id.name === binding)) return
    }
    if (local) {
      for (const statement of body) {
        if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue
        for (const spec of statement.specifiers) {
          if (spec.local.name !== local || spec.type === 'ImportNamespaceSpecifier') continue
          if (spec.type === 'ImportSpecifier' && spec.importKind === 'type') continue
          return follow(statement.source.value, spec.type === 'ImportDefaultSpecifier' ? 'default'
            : spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value)
        }
      }
      return undefined
    }
    if (binding !== 'default') {
      for (const statement of body) {
        if (statement.type !== 'ExportAllDeclaration' || statement.exportKind === 'type') continue
        const result = follow(statement.source.value, binding)
        if (result) return result
      }
    }
    return undefined
  }
}

function packageExport(exports: unknown, subpath: string): string | undefined {
  if (exports !== null && typeof exports === 'object' && !Array.isArray(exports)) {
    const map = exports as Record<string, unknown>
    if (Object.keys(map).some(key => key.startsWith('.'))) {
      if (Object.hasOwn(map, subpath)) return exportTarget(map[subpath])
      const patterns = Object.keys(map).filter(key => key.includes('*')).sort((a, b) =>
        b.indexOf('*') - a.indexOf('*') || b.length - a.length)
      for (const key of patterns) {
        const [head, tail = ''] = key.split('*')
        if (!head || !subpath.startsWith(head) || !subpath.endsWith(tail) || subpath.length <= head.length + tail.length) continue
        const target = exportTarget(map[key])
        return target?.replaceAll('*', subpath.slice(head.length, subpath.length - tail.length))
      }
      return undefined
    }
  }
  return subpath === '.' ? exportTarget(exports) : undefined
}

function exportTarget(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(exportTarget).find(target => target !== undefined)
  if (value !== null && typeof value === 'object') {
    for (const [key, target] of Object.entries(value)) {
      if (!conditions.has(key)) continue
      if (target === null) return undefined
      const selected = exportTarget(target)
      if (selected !== undefined) return selected
    }
  }
  return undefined
}
