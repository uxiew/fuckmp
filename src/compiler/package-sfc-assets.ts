import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, relative, resolve } from 'node:path'
import postcss from 'postcss'
import type { VueTemplateNode } from '@/parser/vue-template-ast.js'
import { canonicalPath, projectRelativePath } from '@/utils/index.js'

const extensions = new Set('png jpg jpeg gif webp svg ico bmp avif apng woff woff2 ttf otf eot wxs mp3 wav mp4 webm'.split(' '))
const wxssTypes: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp', avif: 'image/avif', apng: 'image/apng',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject'
}
const wxssWarningBytes = 64 * 1024
const sources: Record<string, ReadonlySet<string>> = {
  image: new Set(['src']), img: new Set(['src']), 'cover-image': new Set(['src']),
  wxs: new Set(['src']), audio: new Set(['src', 'poster']), video: new Set(['src', 'poster'])
}

export class PackageSfcAssets {
  private readonly packageRoot: string
  private readonly files = new Map<string, string>()
  private readonly wxssDataUris = new Map<string, string>()

  constructor(private readonly source: string, private readonly output: string, private readonly projectRoot?: string) {
    if (projectRoot) {
      this.packageRoot = canonicalPath(projectRoot)
      return
    }
    let dir = dirname(source)
    while (dirname(dir) !== dir && !existsSync(resolve(dir, 'package.json'))) dir = dirname(dir)
    this.packageRoot = canonicalPath(dir === dirname(dir) ? dirname(source) : dir)
  }

  rewriteWxml(wxml: string, destination: string): string {
    const tags = /<!--[\s\S]*?-->|<(wxs)\b((?:[^"'<>]|"[^"]*"|'[^']*')*?)(?<!\/)>([\s\S]*?<\/wxs\s*>)|<([\w-]+)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/g
    return wxml.replace(tags, (tag, wxs?: string, wxsAttrs?: string, body?: string, element?: string, attributes?: string) => {
      const name = wxs ?? element
      const attrs = wxsAttrs ?? attributes
      const keys = name && sources[name]
      if (!keys || attrs === undefined || this.projectRoot && name === 'wxs') return tag
      return '<' + name + attrs.replace(/(\s+)([\w:-]+)(\s*=\s*)(["'])(.*?)\4/g,
        (attribute, space: string, key: string, equal: string, quote: string, value: string) => {
          if (!keys.has(key)) return attribute
          const next = this.asset(value, this.source, destination)
          return space + key + equal + quote + next + quote
        }) + '>' + (body ?? '')
    })
  }

  rewriteInline(node: VueTemplateNode): void {
    if (node.type === 1) {
      const keys = sources[node.tag]
      for (const prop of node.props) {
        if (prop.type === 6 && prop.value && keys?.has(prop.name)) prop.value.content = this.asset(prop.value.content)
      }
    }
    if (node.type === 9) node.branches.forEach(branch => this.rewriteInline(branch))
    if (node.type === 0 || node.type === 1 || node.type === 10 || node.type === 11) {
      node.children.forEach(child => this.rewriteInline(child))
    }
  }

  rewriteWxss(wxss: string, warn: (message: string) => void): string {
    if (!/url\s*\(/i.test(wxss)) return wxss
    const css = postcss.parse(wxss)
    css.walkDecls(decl => {
      decl.value = decl.value.replace(/\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]+))\s*\)/gi,
        (match, double?: string, single?: string, unquoted?: string) => {
          const value = double ?? single ?? unquoted ?? ''
          const asset = this.resolveAsset(value, this.source)
          if (!asset) return match
          const mime = wxssTypes[asset.extension]
          if (!mime) return match
          let uri = this.wxssDataUris.get(asset.file)
          if (!uri) {
            const data = readFileSync(asset.file)
            if (data.length > wxssWarningBytes) {
              warn(`包组件 WXSS 内联资源超过 64 KiB：${value}（${data.length} 字节）`)
            }
            uri = `data:${mime};base64,${data.toString('base64')}`
            this.wxssDataUris.set(asset.file, uri)
          }
          const fragment = asset.suffix.indexOf('#')
          return `url("${uri}${fragment < 0 ? '' : asset.suffix.slice(fragment)}")`
        })
    })
    return css.toString()
  }

  async write(): Promise<void> {
    for (const [source, destination] of this.files) {
      const output = resolve(this.output, destination)
      if (source === output) continue
      await mkdir(dirname(output), { recursive: true })
      if (extname(source).toLowerCase() !== '.wxs') await copyFile(source, output)
      else {
        const code = await readFile(source, 'utf8')
        const rewritten = code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\brequire\(\s*(["'])([^"'\r\n]+)\1\s*\)/g,
          (match, quote?: string, value?: string) => value && quote
            ? `require(${quote}${this.asset(value, source, destination)}${quote})` : match)
        await writeFile(output, rewritten)
      }
    }
  }

  private asset(value: string, source = this.source, destination?: string): string {
    const asset = this.resolveAsset(value, source)
    if (!asset) return value
    const { file, suffix } = asset
    const portable = (name: string) => name.replace(/\\/g, '/')
    const key = createHash('sha256').update(portable(file)).digest('hex').slice(0, 16)
    const target = this.projectRoot ? portable(relative(this.packageRoot, file)) :
      `__fmp_packages/assets/${key}-${basename(file).replace(/[^\w.-]/g, '-')}`
    this.files.set(file, target)
    if (!destination || this.projectRoot && value.startsWith('/')) return '/' + target + suffix
    const link = portable(relative(dirname(destination), target))
    if (this.projectRoot && (value === link + suffix || value === './' + link + suffix)) return value
    return (link.startsWith('.') ? link : './' + link) + suffix
  }

  private resolveAsset(value: string, source: string): { file: string; suffix: string; extension: string } | undefined {
    if (!value || /^(?:[a-z][\w+.-]*:|\/\/|#)|[{}\\]/i.test(value) ||
      (!this.projectRoot && value.startsWith('/'))) return
    const end = value.search(/[?#]/)
    const path = end < 0 ? value : value.slice(0, end)
    const suffix = end < 0 ? '' : value.slice(end)
    const extension = extname(path).slice(1).toLowerCase()
    if (!extensions.has(extension)) return
    const file = this.projectRoot && path.startsWith('/') ? resolve(this.packageRoot, path.slice(1)) :
      resolve(dirname(source), path)
    if (!existsSync(file)) return
    const canonical = canonicalPath(file)
    const internal = projectRelativePath(this.packageRoot, canonical)
    if (isAbsolute(internal) || internal === '..' || internal.startsWith('../') || internal.startsWith('..\\') || !statSync(canonical).isFile()) return
    return { file: canonical, suffix, extension }
  }
}
