/**
 * Agent Skills 开放规范（agentskills.io）与反漂移门禁测试。
 */

import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ALLOWED_FRONTMATTER_KEYS = new Set([
  'name',
  'description',
  'license',
  'compatibility',
  'metadata',
  'allowed-tools'
])

function parseFrontmatter(markdown: string): { frontmatter: Record<string, unknown>; body: string } {
  const lines = markdown.split(/\r?\n/)
  expect(lines[0]).toBe('---')
  const endIndex = lines.indexOf('---', 1)
  expect(endIndex).toBeGreaterThan(1)

  const frontmatter: Record<string, unknown> = {}
  let currentMapKey: string | null = null

  for (const rawLine of lines.slice(1, endIndex)) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue
    if (/^\s{2,}\S/.test(rawLine) && currentMapKey) {
      const idx = rawLine.indexOf(':')
      expect(idx).toBeGreaterThan(0)
      const subKey = rawLine.slice(0, idx).trim()
      const subVal = rawLine.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '')
      ;(frontmatter[currentMapKey] as Record<string, string>)[subKey] = subVal
      continue
    }
    const idx = rawLine.indexOf(':')
    expect(idx).toBeGreaterThan(0)
    const key = rawLine.slice(0, idx).trim()
    const val = rawLine.slice(idx + 1).trim()
    if (!val) {
      currentMapKey = key
      frontmatter[key] = {}
    } else {
      currentMapKey = null
      frontmatter[key] = val.replace(/^['"]|['"]$/g, '')
    }
  }

  return {
    frontmatter,
    body: lines.slice(endIndex + 1).join('\n')
  }
}

describe('fuckmp 内置 Agent Skills 规范与代码同步门禁', () => {
  const rootDir = process.cwd()
  const skillDir = join(rootDir, 'skills', 'fuckmp')
  const skillFile = join(skillDir, 'SKILL.md')

  it('package.json files 发布白名单包含 skills 目录，支持 npx skills add 与 node_modules 发现', () => {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as { files: string[] }
    expect(pkg.files).toContain('skills')
    expect(existsSync(skillFile)).toBe(true)
  })

  it('SKILL.md 严格遵循 agentskills.io 6 字段白名单、目录同名、长度与零宿主耦合规范', () => {
    const raw = readFileSync(skillFile, 'utf8')
    const lineCount = raw.split(/\r?\n/).length
    expect(lineCount).toBeLessThanOrEqual(400)

    const { frontmatter, body } = parseFrontmatter(raw)
    for (const key of Object.keys(frontmatter)) {
      expect(ALLOWED_FRONTMATTER_KEYS.has(key), `unexpected frontmatter key: ${key}`).toBe(true)
    }

    expect(frontmatter.name).toBe('fuckmp')
    expect(typeof frontmatter.description).toBe('string')
    const desc = frontmatter.description as string
    expect(desc.length).toBeGreaterThan(40)
    expect(desc.length).toBeLessThanOrEqual(600)
    expect(desc).not.toMatch(/[<>]/)
    expect(desc).not.toMatch(/\b(?:Codex|Claude Code|request_user_input|AskUserQuestion)\b/)

    expect(body).not.toContain('[TODO:')
    expect(body).not.toMatch(/\$CODEX_HOME|~\/\.codex\/|~\/\.claude\/|~\/\.agents\//)
    expect(body).not.toMatch(/\/Users\//)
  })

  it('references/ 下所有参考文档均从 SKILL.md 显式路由且超过 100 行时包含目录章节', () => {
    const raw = readFileSync(skillFile, 'utf8')
    const refsDir = join(skillDir, 'references')
    expect(existsSync(refsDir)).toBe(true)

    const refFiles = readdirSync(refsDir).filter(file => file.endsWith('.md'))
    expect(refFiles.length).toBeGreaterThanOrEqual(3)

    for (const file of refFiles) {
      const rel = `references/${file}`
      expect(raw).toContain(rel)
      const content = readFileSync(join(refsDir, file), 'utf8')
      expect(content).not.toMatch(/\/Users\//)
      if (content.split(/\r?\n/).length > 100) {
        expect(content).toMatch(/^##\s+(?:目录|Contents|Table of Contents)\s*$/im)
      }
    }

    const linkMatches = [...raw.matchAll(/\]\((references\/[^)#\s]+)\)/g)]
    for (const match of linkMatches) {
      expect(existsSync(join(skillDir, match[1]!)), `broken link: ${match[1]}`).toBe(true)
    }
  })

  it('包含合法的 agents/openai.yaml 且 CLI 真实子命令在技能文档中有据可查', () => {
    const openaiYamlPath = join(skillDir, 'agents', 'openai.yaml')
    expect(existsSync(openaiYamlPath)).toBe(true)
    const yamlText = readFileSync(openaiYamlPath, 'utf8')
    expect(yamlText).toContain('display_name:')
    expect(yamlText).toContain('short_description:')
    expect(yamlText).toContain('$fuckmp')

    const cliRef = readFileSync(join(skillDir, 'references', 'cli-and-verification.md'), 'utf8')
    for (const subcommand of ['fuckmp create', 'fuckmp build', 'fuckmp analyze']) {
      expect(cliRef).toContain(subcommand)
    }
  })
})
