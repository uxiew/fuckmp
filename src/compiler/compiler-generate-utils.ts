import type { ComponentGenerator, PageGenerator } from '@/generator/index.js'
import type { StyleTransformResult, TemplateTransformResult } from '@/transformer/index.js'
import type { GenerateResult, TransformContext } from '@/types/index.js'
import { nativeComponentPlaceholders } from '@/transformer/vue-template-refs.js'

export interface GenerateTargetDeps {
  pageGenerator: Pick<PageGenerator, 'generatePage'>
  componentGenerator: Pick<ComponentGenerator, 'generateComponent'>
}

/**
 * 按当前转换上下文路由到页面或组件生成器。
 */
export async function generateTargetCode(
  results: { template?: TemplateTransformResult; styles?: StyleTransformResult[] },
  context: TransformContext,
  deps: GenerateTargetDeps
): Promise<Omit<GenerateResult, 'js'>> {
  const template = results.template ?? { wxml: '', components: new Set(), eventHandlers: new Map() }
  const result = context.isPage
    ? await deps.pageGenerator.generatePage(
      template,
      results.styles || [],
      context
    )
    : await deps.componentGenerator.generateComponent(template, results.styles || [], context)
  const placeholders = nativeComponentPlaceholders.get(context)
  if (placeholders) result.json.componentPlaceholder = Object.fromEntries(
    Object.entries(placeholders).map(([name, { tag }]) => [name, tag])
  )
  return result
}
