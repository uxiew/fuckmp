import type { TransformContext } from '@/types/index.js'
import { parseScript, traverseAST } from '@/utils/ast-utils.js'
import { isTemplateComponentTag } from '@/parser/template-parser-utils.js'
import type { TemplateTransformResult } from '../template-transformer.js'

export function reuseRenderedSlots(
  wxml: string, slots: Iterable<{ marker: string; content: string }>,
  result: TemplateTransformResult, context: TransformContext
): string {
  for (const { marker, content } of slots) {
    const parts = wxml.split(marker)
    if (parts.length <= 2 || !content) {
      wxml = parts.join(content)
      continue
    }
    const bindings = readBindings(content, result, context)
    if (!bindings) {
      wxml = parts.join(content)
      continue
    }
    const templates = result.uiSlotTemplates ??= []
    const name = marker.slice(4, -3)
    templates.push(`<template name="${name}">${content}</template>`)
    const data = bindings.length ? ` data="{{${bindings.map(key => `${key}: ${key}`).join(', ')}}}"` : ''
    wxml = parts.join(`<template is="${name}"${data} />`)
  }
  return wxml
}

function readBindings(wxml: string, result: TemplateTransformResult, context: TransformContext): string[] | undefined {
  for (const [, tag] of wxml.matchAll(/<([\w-]+)(?=[\s/>])/g)) {
    if (isTemplateComponentTag(tag!)) return undefined
  }
  const bindings = new Set<string>()
  try {
    for (const [, encoded] of wxml.matchAll(/\{\{((?:[^'"}]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|}(?!}))*?)}}/g)) {
      const expression = encoded!.replace(/&(amp|quot|lt|gt);/g, (_, entity: string) =>
        ({ amp: '&', quot: '"', lt: '<', gt: '>' })[entity]!)
      traverseAST(parseScript(`(${expression})`), {
        ReferencedIdentifier({ node: { name } }) {
          if (name !== 'undefined' && name !== 'wxsH' && name !== result.uiCheckboxModule && name !== result.wxmlLiterals?.module &&
              !context.templateWxsModules?.has(name)) bindings.add(name)
        }
      })
    }
  } catch {
    return undefined
  }
  return [...bindings]
}
