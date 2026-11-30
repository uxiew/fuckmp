/**
 * Template 解析器
 */

import { compileTemplate, type CompilerOptions } from '@vue/compiler-sfc'
import type { VueTemplateRoot, VueTemplateNode, VueTemplateElement, VueTemplateProp, VueTemplateDirective } from './vue-template-ast.js'
import { logger } from '@/utils/index.js'
import {
  createTemplateDirectiveInfo,
  createTemplateEventInfo,
  createTemplateModelInfo,
  getTemplateComplexityScore,
  getTemplateNodeLocation,
  getTemplateSlotName,
  getTemplateSlotProps,
  getUniqueTemplateDirectiveNames,
  getUniqueTemplateEventNames,
  isTemplateComponentTag
} from './template-parser-utils.js'

/**
 * 模板解析结果
 */
export interface TemplateParseResult {
  /** 原始模板内容 */
  source: string
  /** 编译后的渲染函数代码 */
  code: string
  /** AST */
  ast: VueTemplateRoot | VueTemplateElement | undefined
  /** 模板中使用的指令 */
  directives: DirectiveInfo[]
  /** 模板中使用的组件 */
  components: Set<string>
  /** 模板中的事件监听器 */
  events: EventInfo[]
  /** 模板中的插槽 */
  slots: SlotInfo[]
  /** 模板中的 v-model */
  models: ModelInfo[]
  /** 编译错误 */
  errors: string[]
  /** 编译提示 */
  tips: string[]
}

/**
 * 指令信息
 */
export interface DirectiveInfo {
  name: string
  arg?: string | undefined
  modifiers: VueTemplateDirective['modifiers']
  expression?: string | undefined
  location: string
}

/**
 * 事件信息
 */
export interface EventInfo {
  name: string
  handler: string
  modifiers: VueTemplateDirective['modifiers']
  location: string
}

/**
 * 插槽信息
 */
export interface SlotInfo {
  name: string
  props?: Record<string, string | undefined>
  location: string
}

/**
 * v-model 信息
 */
export interface ModelInfo {
  property: string
  event: string
  modifiers: VueTemplateDirective['modifiers']
  location: string
}

/**
 * Template 解析器类
 */
export class TemplateParser {
  /**
   * 解析模板内容
   */
  async parseTemplate(
    content: string,
    filename: string,
    options?: CompilerOptions
  ): Promise<TemplateParseResult> {
    try {
      logger.debug(`解析模板: ${filename}`)

      // 编译模板
      const compiled = compileTemplate({
        source: content,
        id: filename,
        filename,
        compilerOptions: {
          mode: 'module',
          ...options
        }
      })

      // 初始化结果
      const result: TemplateParseResult = {
        source: content,
        code: compiled.code,
        ast: compiled.ast,
        directives: [],
        components: new Set(),
        events: [],
        slots: [],
        models: [],
        errors: compiled.errors.map(err => typeof err === 'string' ? err : err.message),
        tips: compiled.tips
      }

      // 分析 AST
      if (compiled.ast) {
        this.analyzeAST(compiled.ast, result)
      }

      logger.debug(`模板解析完成: ${filename}`)
      return result

    } catch (error) {
      logger.error(`模板解析失败: ${filename}`, error as Error)
      throw error
    }
  }

  /**
   * 分析模板 AST
   */
  private analyzeAST(ast: VueTemplateRoot, result: TemplateParseResult): void {
    this.traverseNode(ast, result)
  }

  /**
   * 遍历节点
   */
  private traverseNode(node: VueTemplateNode, result: TemplateParseResult): void {
    if (!node) return

    // 处理元素节点
    if (node.type === 1) { // ELEMENT
      this.handleElementNode(node, result)
    }

    // 递归处理子节点
    if ('children' in node && node.type !== 8) {
      node.children.forEach(child => {
        this.traverseNode(child, result)
      })
    }
  }

  /**
   * 处理元素节点
   */
  private handleElementNode(node: VueTemplateElement, result: TemplateParseResult): void {
    const tag = node.tag

    // 检查是否为组件
    if (isTemplateComponentTag(tag)) {
      result.components.add(tag)
    }

    // 处理属性和指令
    if (node.props) {
      node.props.forEach(prop => {
        this.handleProp(prop, result)
      })
    }

    // 处理插槽
    if (tag === 'slot') {
      this.handleSlot(node, result)
    }
  }

  /**
   * 处理属性
   */
  private handleProp(prop: VueTemplateProp, result: TemplateParseResult): void {
    const location = getTemplateNodeLocation(prop)

    if (prop.type === 6) { // ATTRIBUTE
      // 普通属性
      return
    }

    if (prop.type === 7) { // DIRECTIVE
      const directive = createTemplateDirectiveInfo(prop, location)

      result.directives.push(directive)

      // 特殊处理
      if (prop.name === 'on') {
        // 事件监听器
        result.events.push(createTemplateEventInfo(prop, location))
      } else if (prop.name === 'model') {
        // v-model
        result.models.push(createTemplateModelInfo(prop, location))
      }
    }
  }

  /**
   * 处理插槽
   */
  private handleSlot(node: VueTemplateElement, result: TemplateParseResult): void {
    const slot: SlotInfo = {
      name: getTemplateSlotName(node),
      props: getTemplateSlotProps(node),
      location: getTemplateNodeLocation(node)
    }

    result.slots.push(slot)
  }

  /**
   * 获取模板中使用的所有指令
   */
  getDirectives(result: TemplateParseResult): string[] {
    return getUniqueTemplateDirectiveNames(result.directives)
  }

  /**
   * 获取模板中使用的所有组件
   */
  getComponents(result: TemplateParseResult): string[] {
    return Array.from(result.components)
  }

  /**
   * 获取模板中的所有事件
   */
  getEvents(result: TemplateParseResult): string[] {
    return getUniqueTemplateEventNames(result.events)
  }

  /**
   * 检查是否使用了特定指令
   */
  hasDirective(result: TemplateParseResult, directiveName: string): boolean {
    return result.directives.some(d => d.name === directiveName)
  }

  /**
   * 检查是否使用了 v-model
   */
  hasVModel(result: TemplateParseResult): boolean {
    return result.models.length > 0
  }

  /**
   * 检查是否使用了插槽
   */
  hasSlots(result: TemplateParseResult): boolean {
    return result.slots.length > 0
  }

  /**
   * 获取模板复杂度评分
   */
  getComplexityScore(result: TemplateParseResult): number {
    return getTemplateComplexityScore(result)
  }
}
