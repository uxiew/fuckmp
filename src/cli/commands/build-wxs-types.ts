import type { Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { watch } from 'chokidar'
import fg from 'fast-glob'
import { logger } from '@/utils/index.js'
import { updateWxsTypes, wxsDeclarationSuffix } from './wxs-types.js'

export async function prepareBuildWxsTypes(input: string, output: string, watching: boolean) {
  const config = await stat('tsconfig.json').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (!config?.isFile()) return

  const inputRoot = resolve(input)
  const outputRoot = resolve(output)
  const outputPath = relative(inputRoot, outputRoot)
  const ignores = ['**/node_modules/**']
  const isOutputInsideInput = Boolean(
    outputPath && !isAbsolute(outputPath) && outputPath !== '..' && !outputPath.startsWith('..' + sep)
  )
  if (isOutputInsideInput) {
    ignores.push(fg.escapePath(outputPath.split(sep).join('/')) + '/**')
  }
  const pattern = '**/*.wxs'
  const files = await fg([pattern, `**/*${wxsDeclarationSuffix}`], { cwd: inputRoot, ignore: ignores, followSymbolicLinks: false })
  const sources = new Set(files.map(file => file.endsWith(wxsDeclarationSuffix)
    ? file.slice(0, -wxsDeclarationSuffix.length) + '.wxs' : file))

  const refresh = async (file: string) => {
    try {
      const target = isAbsolute(file) ? file : join(inputRoot, file)
      await updateWxsTypes(target, 'auto')
    } catch (error) {
      logger.warn((error as Error).message)
    }
  }
  for (const file of sources) await refresh(file)
  if (watching) {
    const watcher = watch('.', {
      cwd: inputRoot,
      followSymlinks: false,
      ignored: (filePath: string, stats?: Stats) => {
        const abs = resolve(inputRoot, filePath)
        if (/(?:^|[\\/])node_modules(?:$|[\\/])/.test(abs)) return true
        if (isOutputInsideInput && (abs === outputRoot || abs.startsWith(outputRoot + sep))) return true
        return Boolean(stats?.isFile() && !/\.wxs$/i.test(filePath))
      }
    })
    let pending = Promise.resolve()
    watcher.on('all', (_event, file) => {
      if (/\.wxs$/i.test(file)) pending = pending.then(() => refresh(file))
    })
    watcher.on('error', error => logger.warn(error instanceof Error ? error.message : String(error)))
    return watcher
  }
  return undefined
}
