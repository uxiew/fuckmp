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
  const outputPath = relative(inputRoot, resolve(output))
  const ignores = ['**/node_modules/**']
  if (outputPath && !isAbsolute(outputPath) && outputPath !== '..' && !outputPath.startsWith('..' + sep)) {
    ignores.push(fg.escapePath(outputPath.split(sep).join('/')) + '/**')
  }
  const pattern = '**/*.wxs'
  const files = await fg([pattern, `**/*${wxsDeclarationSuffix}`], { cwd: inputRoot, ignore: ignores, followSymbolicLinks: false })
  const sources = new Set(files.map(file => file.endsWith(wxsDeclarationSuffix)
    ? file.slice(0, -wxsDeclarationSuffix.length) + '.wxs' : file))

  const refresh = async (file: string) => {
    try {
      await updateWxsTypes(join(inputRoot, file), 'auto')
    } catch (error) {
      logger.warn((error as Error).message)
    }
  }
  for (const file of sources) await refresh(file)
  if (watching) {
    const watcher = watch(pattern, { cwd: inputRoot, ignored: ignores, followSymlinks: false, useFsEvents: false })
    let pending = Promise.resolve()
    watcher.on('all', (_event, file) => {
      if (file.endsWith('.wxs')) pending = pending.then(() => refresh(file))
    })
    watcher.on('error', error => logger.warn(error.message))
    return watcher
  }
  return undefined
}
