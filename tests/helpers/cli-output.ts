import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Script } from 'node:vm'

async function checkJavaScript(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const entry of entries) {
    const filename = join(directory, entry.name)
    if (entry.isDirectory()) await checkJavaScript(filename)
    else if (entry.isFile() && entry.name.endsWith('.js')) {
      new Script(await readFile(filename, 'utf8'), { filename })
    }
  }
}

export async function checkAndRemoveCliProject(root: string, outputs = ['dist']): Promise<void> {
  try {
    for (const output of outputs) await checkJavaScript(join(root, output))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
