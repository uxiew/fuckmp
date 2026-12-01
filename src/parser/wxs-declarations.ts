import type { File } from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { NativeFunctionCodegenError } from './native-function-codegen.js'

export interface WxsDeclaration {
  name: string | undefined
  source?: string
  code?: string
  line: number
  bodyLine: number
}

export class WxsError extends NativeFunctionCodegenError {
  constructor(readonly file: string, line: number, message: string) {
    super(line, 'WXS: ' + message, file)
  }
}

export function extractWxsBlocks(source: string, file: string): { source: string; declarations: WxsDeclaration[] } {
  const declarations: WxsDeclaration[] = []
  const tokens = /<!--[\s\S]*?(?:-->|$)|\{\{[\s\S]*?\}\}|<(\/?)([\w][\w:-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/g
  const rawEnds: Record<string, RegExp> = { script: /<\/script\s*>/g, style: /<\/style\s*>/g, wxs: /<\/wxs\s*>/g }
  const lineAt = (offset: number) => source.slice(0, offset).split('\n').length
  let clean = ''
  let copied = 0
  let templates = 0
  let match: RegExpExecArray | null
  while ((match = tokens.exec(source))) {
    const [tag, closing, name, attrs] = match
    if (!name || attrs === undefined) continue
    const selfClosing = tag.endsWith('/>')
    if (name === 'template' && !selfClosing) templates += closing ? -1 : 1
    const close = Object.hasOwn(rawEnds, name) ? rawEnds[name] : undefined
    if (!close || closing) continue
    const props = new Map([...attrs.matchAll(/([^\s/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)]
      .map(([, key, double, single, bare]) => [key!, double ?? single ?? bare ?? '']))
    const isWxs = name === 'wxs' || (name === 'script' && templates === 0 && props.get('lang') === 'wxs')
    const bodyStart = tokens.lastIndex
    close.lastIndex = bodyStart
    const endTag = selfClosing ? undefined : close.exec(source)
    if (endTag) tokens.lastIndex = close.lastIndex
    if (!isWxs) continue
    const line = lineAt(match.index)
    if (!selfClosing && !endTag) throw new WxsError(file, line, `<${name}> 缺少闭合标签；可改用独立 <wxs> 块`)
    if (props.has('src') && !props.get('src')) throw new WxsError(file, line, 'src 必须是非空静态路径')
    if ([...props.keys()].some(key => /^(?:v-|:|@|#)/.test(key))) throw new WxsError(file, line, '模块声明只支持静态属性')
    const code = endTag ? source.slice(bodyStart, endTag.index) : ''
    const src = props.get('src')
    if (src && code.trim()) throw new WxsError(file, line, 'src 与内联代码不能同时使用')
    if (name === 'script' && /<\/wxs\s*>/.test(code)) {
      throw new WxsError(file, line, '内联代码含 </wxs>，请改为外部 .wxs 文件')
    }
    declarations.push({
      name: props.get('module'), line, bodyLine: lineAt(bodyStart),
      ...(src ? { source: src } : { code })
    })
    clean += source.slice(copied, match.index) + source.slice(match.index, tokens.lastIndex).replace(/[^\r\n]/g, ' ')
    copied = tokens.lastIndex
  }
  return { source: clean + source.slice(copied), declarations }
}

export function extractWxsImports(ast: File, file: string): WxsDeclaration[] {
  const declarations: WxsDeclaration[] = []
  traverseAST(ast, {
    ImportDeclaration(path) {
      const { node } = path
      if (!/\.wxs(?:$|[?#])/i.test(node.source.value)) return
      const line = node.loc?.start.line ?? 1
      const specifier = node.specifiers[0]
      if (node.importKind === 'type' || node.specifiers.length !== 1 || specifier?.type !== 'ImportDefaultSpecifier') {
        throw new WxsError(file, line, '只支持在 <script setup> 中默认导入 .wxs 模块')
      }
      const name = specifier.local.name
      const binding = path.scope.getBinding(name)
      const reference = binding?.referencePaths[0] ?? binding?.constantViolations[0]
      if (reference) throw new WxsError(file, reference.node.loc?.start.line ?? line, `模块 ${name} 只能在模板中使用`)
      declarations.push({ name, source: node.source.value, line, bodyLine: line })
      path.remove()
    }
  })
  return declarations
}
