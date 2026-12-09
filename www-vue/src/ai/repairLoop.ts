/**
 * Silent Repair Loop (up to 2 automatic retries using the fast `editor` role)
 * for HomeSpec and HomePatch LLM generations.
 *
 * Flow:
 *   1. Run initial completion -> parse JSON -> 4-layer deterministic validation.
 *   2. If hard validation errors remain (or JSON was unparseable), silently send
 *      the concise Layer 4 repair diagnostic payload to the `editor` role (max 2 turns).
 *   3. If still partial after 2 retries:
 *      - If usable geometry/ops exist, return `partial: true` with explicit warnings
 *        so the UI displays `VALIDATION_PARTIAL` ("Apply Valid Items" / "Regenerate").
 *      - Otherwise throw `AiClientError(INVALID_AI_OUTPUT)` with raw output preserved.
 */

import { mapToAiUiError } from './errors'
import type { HomePatch, HomeSpec } from './homeSpec'
import {
  AiClientError,
  extractJsonFromText,
  streamLlmCompletion,
  type LlmMessage,
  type StreamCompletionParams,
  type StreamCompletionResult,
} from './llmService'
import {
  validateHomePatch,
  validateHomeSpec,
  type ValidateOptions,
  type ValidationResult,
} from './validator'

export interface RepairLoopResult<T> {
  data: T
  rawText: string
  warnings: string[]
  partial: boolean
  repairAttempts: number
  model?: string
}

export type StreamRunner = (params: StreamCompletionParams) => Promise<StreamCompletionResult>

export async function runWithSpecRepairLoop(params: {
  initialMessages: LlmMessage[]
  responseSchema: Record<string, unknown>
  validateOpts: ValidateOptions
  role?: 'architect' | 'editor'
  sessionId?: string
  maxRepairs?: number
  enableTools?: boolean
  signal?: AbortSignal
  onStage?: (stage: 'generating' | 'validating' | 'repairing', attempt?: number) => void
  onDelta?: (text: string) => void
  streamRunner?: StreamRunner
}): Promise<RepairLoopResult<HomeSpec>> {
  const runner = params.streamRunner ?? streamLlmCompletion
  const maxRepairs = params.maxRepairs ?? 2
  const conversation: LlmMessage[] = [...params.initialMessages]

  params.onStage?.('generating')
  let res = await runner({
    task: 'generate_homespec',
    role: params.role ?? 'architect',
    sessionId: params.sessionId,
    messages: conversation,
    responseSchema: params.responseSchema,
    enableTools: params.enableTools,
    signal: params.signal,
    onDelta: params.onDelta,
  })

  let lastValidation: ValidationResult<HomeSpec> | null = null
  let attempts = 0

  for (let attempt = 0; attempt <= maxRepairs; attempt++) {
    params.onStage?.('validating')
    const parsed = res.json ?? extractJsonFromText(res.text)
    if (parsed !== null) {
      lastValidation = validateHomeSpec(parsed, params.validateOpts)
      if (lastValidation.valid) {
        return {
          data: lastValidation.sanitized,
          rawText: res.text,
          warnings: lastValidation.warnings.map((w) => w.message),
          partial: lastValidation.droppedCount > 0,
          repairAttempts: attempts,
          model: res.model,
        }
      }
    }

    if (attempt === maxRepairs) {
      break
    }

    attempts++
    params.onStage?.('repairing', attempts)
    const feedback =
      lastValidation?.repairPromptPayload ??
      'Your previous response could not be parsed as valid JSON. Return ONLY raw valid HomeSpec JSON matching the schema.'

    conversation.push({ role: 'assistant', content: res.text || '{}' })
    conversation.push({ role: 'user', content: feedback })

    res = await runner({
      task: 'repair_homespec',
      role: 'editor',
      sessionId: params.sessionId,
      messages: conversation,
      responseSchema: params.responseSchema,
      signal: params.signal,
      onDelta: params.onDelta,
    })
  }

  // Graceful partial-apply safety when usable geometry survived
  if (
    lastValidation &&
    (lastValidation.sanitized.walls.length > 0 || lastValidation.sanitized.rooms.length > 0)
  ) {
    return {
      data: lastValidation.sanitized,
      rawText: res.text,
      warnings: [
        ...lastValidation.errors.map((e) => `${e.path}: ${e.message}`),
        ...lastValidation.warnings.map((w) => w.message),
      ],
      partial: true,
      repairAttempts: attempts,
      model: res.model,
    }
  }

  throw new AiClientError(
    mapToAiUiError({
      code: 'INVALID_AI_OUTPUT',
      detail: lastValidation?.errors.map((e) => e.message).join('; ') || 'Invalid JSON output',
      rawOutput: res.text.slice(0, 2000),
    }),
  )
}

export async function runWithPatchRepairLoop(params: {
  initialMessages: LlmMessage[]
  currentSpec: HomeSpec
  responseSchema: Record<string, unknown>
  validateOpts: ValidateOptions
  sessionId?: string
  maxRepairs?: number
  enableTools?: boolean
  signal?: AbortSignal
  onStage?: (stage: 'generating' | 'validating' | 'repairing', attempt?: number) => void
  onDelta?: (text: string) => void
  streamRunner?: StreamRunner
}): Promise<RepairLoopResult<HomePatch>> {
  const runner = params.streamRunner ?? streamLlmCompletion
  const maxRepairs = params.maxRepairs ?? 2
  const conversation: LlmMessage[] = [...params.initialMessages]

  params.onStage?.('generating')
  let res = await runner({
    task: 'generate_homepatch',
    role: 'editor',
    sessionId: params.sessionId,
    messages: conversation,
    responseSchema: params.responseSchema,
    enableTools: params.enableTools,
    signal: params.signal,
    onDelta: params.onDelta,
  })

  let lastValidation: ValidationResult<HomePatch> | null = null
  let attempts = 0

  for (let attempt = 0; attempt <= maxRepairs; attempt++) {
    params.onStage?.('validating')
    const parsed = res.json ?? extractJsonFromText(res.text)
    if (parsed !== null) {
      lastValidation = validateHomePatch(parsed, params.currentSpec, params.validateOpts)
      if (lastValidation.valid) {
        return {
          data: lastValidation.sanitized,
          rawText: res.text,
          warnings: lastValidation.warnings.map((w) => w.message),
          partial: lastValidation.droppedCount > 0,
          repairAttempts: attempts,
          model: res.model,
        }
      }
    }

    if (attempt === maxRepairs) break

    attempts++
    params.onStage?.('repairing', attempts)
    const feedback =
      lastValidation?.repairPromptPayload ??
      'Your previous response could not be parsed as valid HomePatch JSON. Return ONLY raw JSON with { "summary": "...", "ops": [...] }.'

    conversation.push({ role: 'assistant', content: res.text || '{}' })
    conversation.push({ role: 'user', content: feedback })

    res = await runner({
      task: 'repair_homepatch',
      role: 'editor',
      sessionId: params.sessionId,
      messages: conversation,
      responseSchema: params.responseSchema,
      signal: params.signal,
      onDelta: params.onDelta,
    })
  }

  if (lastValidation && lastValidation.sanitized.ops.length > 0) {
    return {
      data: lastValidation.sanitized,
      rawText: res.text,
      warnings: [
        ...lastValidation.errors.map((e) => `${e.path}: ${e.message}`),
        ...lastValidation.warnings.map((w) => w.message),
      ],
      partial: true,
      repairAttempts: attempts,
      model: res.model,
    }
  }

  throw new AiClientError(
    mapToAiUiError({
      code: 'INVALID_AI_OUTPUT',
      detail: lastValidation?.errors.map((e) => e.message).join('; ') || 'Invalid patch JSON',
      rawOutput: res.text.slice(0, 2000),
    }),
  )
}
