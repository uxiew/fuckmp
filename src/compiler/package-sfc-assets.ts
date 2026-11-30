import { createHash } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, relative, resolve } from 'node:path'
import postcss from 'postcss'
import type { VueTemplateNode } from '@/parser/vue-template-ast.js'

const extensions = new Set('png jpg jpeg gif webp svg ico bmp avif apng woff woff2 ttf otf eot wxs mp3 wav mp4 webm'.split(' '))
const sources: Record<string, ReadonlySet<string>> = {
  image: new Set(['src']), img: new Set(['src']), 'cover-image': new Set(['src']),
  wxs: new Set(['src']), audio: new Set(['src', 'poster']), video: new Set(['src', 'poster'])
}

export class PackageSfcAssets {
  private readonly packageRoot: string
  private readonly files = new Map<string, string>()

  constructor(private readonly source: string, private readonly output: string) {
    let dir = dirname(source)
    while (dirname(dir) !== dir && !existsSync(resolve(dir, 'package.json'))) dir = dirname(dir)
    this.packageRoot = dir === dirname(dir) ? dirname(source) : dir
  }

  rewriteWxml(wxml: string, destination: string): string {
    const tags = /<!--[\s\S]*?-->|<(wxs)\b((?:[^"'<>]|"[^"]*"|'[^']*')*?)(?<!\/)>([\s\S]*?<\/wxs\s*>)|<([\w-]+)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/g
    return wxml.replace(tags, (tag, wxs?: string, wxsAttrs?: string, body?: string, element?: string, attributes?: string) => {
      const name = wxs ?? element
      const attrs = wxsAttrs ?? attributes
      const keys = name && sources[name]
      if (!keys || attrs === undefined) return tag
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

  rewriteWxss(wxss: string, destination?: string): string {
    if (!/url\s*\(/i.test(wxss)) return wxss
    const css = postcss.parse(wxss)
    css.walkDecls(decl => {
      decl.value = decl.value.replace(/\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]+))\s*\)/gi,
        (match, double?: string, single?: string, unquoted?: string) => {
          const value = double ?? single ?? unquoted ?? ''
          const next = this.asset(value, this.source, destination)
          return next === value ? match : `url("${next}")`
        })
    })
    return css.toString()
  }

  async write(): Promise<void> {
    for (const [source, destination] of this.files) {
      const output = resolve(this.output, destination)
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
    if (!value || /^(?:[a-z][\w+.-]*:|[\/#])|[{}\\]/i.test(value)) return value
    const end = value.search(/[?#]/)
    const path = end < 0 ? value : value.slice(0, end)
    const suffix = end < 0 ? '' : value.slice(end)
    if (!extensions.has(extname(path).slice(1).toLowerCase())) return value
    const portable = (name: string) => name.replace(/\\/g, '/')
    const file = resolve(dirname(source), path)
    if (!existsSync(file)) return value
    const canonical = realpathSync(file)
    const internal = relative(this.packageRoot, canonical)
    if (isAbsolute(internal) || internal === '..' || internal.startsWith('../') || internal.startsWith('..\\') || !statSync(canonical).isFile()) return value
    const key = createHash('sha256').update(portable(canonical)).digest('hex').slice(0, 16)
    const target = `__fmp_packages/assets/${key}-${basename(canonical).replace(/[^\w.-]/g, '-')}`
    this.files.set(canonical, target)
    if (!destination) return '/' + target + suffix
    const link = portable(relative(dirname(destination), target))
    return (link.startsWith('.') ? link : './' + link) + suffix
  }
}
