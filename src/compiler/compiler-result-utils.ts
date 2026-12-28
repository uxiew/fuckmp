/**
 * 编译结果构造辅助函数。
 */

import type { CompileResult, TransformContext } from '@/types/index.js'
import { WxsError } from '@/parser/wxs-declarations.js'
import { DynamicComponentError } from './compiler-dynamic-components.js'
import type { CompilerTransformPipelineResult } from './compiler-transform-pipeline.js'

export class InlineSfcError extends Error {
  constructor(readonly file: string, readonly line: number, message: string) {
    super(`${file}:${line}: ${message}`)
  }
}

export class ReadonlyInjectWriteError extends Error {
  constructor(readonly file: string, readonly line: number, variable: string) {
    super(`${file}:${line}: 不能修改只读注入值 "${variable}"；请调用提供方暴露的更新函数，或用同一注入绑定的 !isReadonly(${variable}) 分支保护写入（if、三元、短路条件，或 if (isReadonly(${variable})) return 提前返回）`)
  }
}

/**
 * 创建空编译结果。
 */
export function createCompileResult(): CompileResult {
  return {
    success: [],
    errors: [],
    warnings: [],
    stats: {
      total: 0,
      success: 0,
      failed: 0,
      duration: 0
    }
  }
}

/**
 * 顺序编译文件并维护 CompileResult 的成功/失败统计。
 */
export async function compileFilesWithResult(
  files: string[],
  result: CompileResult,
  compileFile: (filePath: string) => Promise<void>
): Promise<void> {
  result.stats.total = files.length

  for (const filePath of files) {
    try {
      await compileFile(filePath)
      result.success.push(filePath)
      result.stats.success++
    } catch (error) {
      result.errors.push(createCompileError(filePath, error))
      result.stats.failed++
    }
  }
}

/**
 * 创建输入目录缺失时的编译结果。
 */
export function createMissingInputResult(inputPath: string, duration: number): CompileResult {
  return {
    ...createCompileResult(),
    errors: [
      {
        file: inputPath,
        message: createMissingInputMessage(inputPath)
      }
    ],
    stats: {
      total: 1,
      success: 0,
      failed: 1,
      duration
    }
  }
}

/**
 * 创建单文件编译错误对象。
 */
export function createCompileError(
  filePath: string,
  error: unknown
): CompileResult['errors'][number] {
  const normalizedError = normalizeError(error)
  const hasLocation = error instanceof WxsError || error instanceof InlineSfcError ||
    error instanceof DynamicComponentError || error instanceof ReadonlyInjectWriteError
  const compileError: CompileResult['errors'][number] = {
    file: hasLocation ? error.file : filePath,
    message: normalizedError.message
  }
  if (hasLocation && error.line !== undefined) compileError.line = error.line

  if (normalizedError.stack) {
    compileError.stack = normalizedError.stack
  }

  return compileError
}

/**
 * 创建输入目录缺失错误信息。
 */
export function createMissingInputMessage(inputPath: string): string {
  return `输入目录不存在或不可访问: ${inputPath}`
}

/**
 * 汇总单个 SFC 编译阶段收集到的模板、样式与脚本降级/诊断警告，并换算为源文件真实行号。
 */
export function collectSfcDiagnostics(
  context: TransformContext,
  results: CompilerTransformPipelineResult,
  templateStart: number,
  scriptStart: number
): NonNullable<TransformContext['scriptWarnings']> {
  const capabilityLocations = new Map<string, number[]>()
  for (const entry of context.templateUnsupported?.locations ?? []) {
    const list = capabilityLocations.get(entry.capability) ?? []
    list.push(entry.line)
    capabilityLocations.set(entry.capability, list)
  }

  const hasScopedSlotDowngrade = Boolean(
    results.template?.slotWarnings?.some(warning => warning.message.startsWith('作用域插槽声明降级:'))
  )

  return [
    ...(context.templateUnsupported?.capabilities ?? [])
      .filter(
        (capability: string) =>
          capability !== 'transition' &&
          capability !== 'keep-alive' &&
          (capability !== 'scoped slots' || !hasScopedSlotDowngrade)
      )
      .flatMap((capability: string) => {
        const lines = capabilityLocations.get(capability)
        if (!lines || lines.length === 0) return [{ message: `模板降级: ${capability}` }]
        return lines.map(line => ({ message: `模板降级: ${capability}`, line: templateStart + line - 1 }))
      }),
    ...(results.template?.modelWarnings ?? []).map(({ message, line }) => ({ message, line: templateStart + line - 1 })),
    ...(results.template?.uiWarnings ?? []).map(({ message, line }) => ({ message, line: templateStart + line - 1 })),
    ...(results.template?.slotWarnings ?? []).map(({ message, line }) => ({ message, line: templateStart + line - 1 })),
    ...(results.template?.eventWarnings ?? []).map(({ message, line }) => ({ message, line: templateStart + line - 1 })),
    ...(context.templateWxsWarnings ?? []).map(({ message, line }) => ({ message, line: templateStart + line - 1 })),
    ...(context.scriptWarnings ?? []).map(({ message, line }) =>
      line === undefined ? { message } : { message, line: scriptStart + line - 1 }
    )
  ]
}

/**
 * 归一化未知异常值。
 */
function normalizeError(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) {
    return {
      message: error.message,
      ...(error.stack && { stack: error.stack })
    }
  }

  return {
    message: String(error)
  }
}
