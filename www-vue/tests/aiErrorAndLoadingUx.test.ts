import { describe, it, expect } from 'vitest'
import {
  extractCleanErrorDetail,
  filterChatModels,
  mapToAiUiError,
  resolveEffectiveModel,
} from '../src/ai/errors'
import { computeRoomLabelPosition, renderBlueprintSvgString } from '../src/ai/blueprintSvg'

describe('AI Error Taxonomy, Model Noise Filtering & Automatic-by-Default UX', () => {
  it('filters out non-chat noise models (whisper, tts, embedding, dall-e, moderation, realtime)', () => {
    const filtered = filterChatModels([
      { id: 'gpt-4.1-mini', name: 'GPT-4.1 Mini', vision: true },
      { id: 'whisper-1', name: 'Whisper' },
      { id: 'tts-1-hd', name: 'TTS' },
      { id: 'text-embedding-3-large', name: 'Embedding' },
      { id: 'dall-e-3', name: 'DALL-E 3' },
      { id: 'omni-moderation-latest', name: 'Moderation' },
      { id: 'gpt-4o-realtime-preview', name: 'Realtime' },
      { id: 'meta-llama/llama-3.3-70b-instruct:free', name: 'Llama 3.3' },
    ])

    expect(filtered.map((m) => m.id)).toEqual([
      'gpt-4.1-mini',
      'meta-llama/llama-3.3-70b-instruct:free',
    ])
    expect(filtered[1].free).toBe(true)
  })

  it('resolves Automatic-by-default models cleanly when Model field is blank', () => {
    expect(resolveEffectiveModel({ provider: 'openrouter', configuredModel: '' })).toMatchObject({
      isAutomatic: true,
      modelId: 'openrouter/auto',
    })
    expect(
      resolveEffectiveModel({
        provider: 'home_assistant',
        configuredModel: '',
        aiTaskEntities: ['ai_task.google_ai_task'],
      }),
    ).toMatchObject({
      isAutomatic: true,
      modelId: 'ai_task.google_ai_task',
    })
    expect(
      resolveEffectiveModel({
        provider: 'ollama',
        configuredModel: '',
        availableModels: [{ id: 'qwen2.5:14b', name: 'qwen2.5:14b' }],
      }),
    ).toMatchObject({
      isAutomatic: true,
      modelId: 'qwen2.5:14b',
    })
    expect(
      resolveEffectiveModel({ provider: 'openai', configuredModel: 'gpt-5-mini' }),
    ).toMatchObject({
      isAutomatic: false,
      modelId: 'gpt-5-mini',
    })
  })

  it('maps every backend error code to actionable plain-language recovery CTAs', () => {
    const authAddon = mapToAiUiError({ code: 'AUTH_INVALID', apiKeySource: 'addon-options' })
    expect(authAddon.message).toContain('Add-on Configuration')
    expect(authAddon.actions.map((a) => a.id)).toContain('open_settings')

    const rateLimited = mapToAiUiError({ code: 'RATE_LIMITED', retryAfterSec: 42 })
    expect(rateLimited.retryable).toBe(true)
    expect(rateLimited.retryAfterSec).toBe(42)

    const modelNotFound = mapToAiUiError({ code: 'MODEL_NOT_FOUND' })
    expect(modelNotFound.actions.map((a) => a.id)).toContain('reset_model_auto')

    const visionErr = mapToAiUiError({ code: 'VISION_UNSUPPORTED' })
    expect(visionErr.actions.map((a) => a.id)).toEqual(['pick_vision_model', 'switch_to_text'])

    const notCfgWithHa = mapToAiUiError({ code: 'NOT_CONFIGURED', hasHaAiTask: true })
    expect(notCfgWithHa.actions.map((a) => a.id)).toEqual([
      'open_settings',
      'use_ha_ai',
      'quick_auto_layout',
    ])

    const ollamaNet = mapToAiUiError({ code: 'NETWORK_UNREACHABLE', provider: 'ollama' })
    expect(ollamaNet.message).toContain('OLLAMA_HOST=0.0.0.0')

    const partial = mapToAiUiError({ code: 'VALIDATION_PARTIAL', warnings: ['Stripped item X'] })
    expect(partial.actions.map((a) => a.id)).toContain('apply_valid_items')
    expect(partial.warnings).toEqual(['Stripped item X'])

    const cancelled = mapToAiUiError({ code: 'CANCELLED' })
    expect(cancelled.retryable).toBe(true)
    expect(cancelled.message).toContain('prompt')
  })

  it('reclassifies HTTP 402, Model is unavailable, and FreeUsageLimitError cleanly and extracts JSON messages up to 600 chars', () => {
    const longMsg = `Balance is empty on this account. ${'Please add credits to continue authoring. '.repeat(10)}`
    expect(longMsg.length).toBeGreaterThan(350)
    expect(longMsg.length).toBeLessThan(600)

    const quota402 = mapToAiUiError({
      code: 'NETWORK_UNREACHABLE',
      httpStatus: 402,
      detail: JSON.stringify({ error: { message: longMsg } }),
    })
    expect(quota402.code).toBe('QUOTA_EXCEEDED')
    expect(quota402.detail).toBe(longMsg.trim())
    expect(quota402.detail).not.toContain('{"error"')

    const modelUnavailable400 = mapToAiUiError({
      code: 'NETWORK_UNREACHABLE',
      httpStatus: 400,
      detail: JSON.stringify({
        error: { type: 'ModelDeprecated', message: 'Model is unavailable: claude-sonnet-4-5' },
      }),
    })
    expect(modelUnavailable400.code).toBe('MODEL_NOT_FOUND')
    expect(modelUnavailable400.detail).toBe('Model is unavailable: claude-sonnet-4-5')
    expect(modelUnavailable400.actions.map((a) => a.id)).toContain('reset_model_auto')

    const freeLimit = mapToAiUiError({
      code: 'NETWORK_UNREACHABLE',
      httpStatus: 429,
      detail: JSON.stringify({
        error: { type: 'FreeUsageLimitError', message: 'Daily free usage limit reached' },
      }),
    })
    expect(freeLimit.code).toBe('RATE_LIMITED')
    expect(freeLimit.retryable).toBe(true)

    const huge = 'X'.repeat(700)
    const extracted = extractCleanErrorDetail(JSON.stringify({ error: { message: huge } }))
    expect(extracted.detail?.length).toBe(600)
    expect(extracted.detail?.endsWith('...')).toBe(true)

    // Top-level type/detail JSON payloads and unknown backend codes (e.g. BAD_REQUEST)
    const topLevelFree = mapToAiUiError({
      code: 'BAD_REQUEST',
      httpStatus: 400,
      detail: JSON.stringify({ type: 'FreeUsageLimitError', message: 'Daily cap reached' }),
    })
    expect(topLevelFree.code).toBe('RATE_LIMITED')
    expect(topLevelFree.detail).toBe('Daily cap reached')

    const topLevelDeprecated = mapToAiUiError({
      code: 'BAD_REQUEST',
      httpStatus: 400,
      detail: JSON.stringify({ type: 'ModelDeprecated', message: 'Use a newer model' }),
    })
    expect(topLevelDeprecated.code).toBe('MODEL_NOT_FOUND')
    expect(topLevelDeprecated.detail).toBe('Use a newer model')

    const fastApiDetail = mapToAiUiError({
      code: 'NETWORK_UNREACHABLE',
      httpStatus: 400,
      detail: JSON.stringify({ detail: 'Model does not exist' }),
    })
    expect(fastApiDetail.code).toBe('MODEL_NOT_FOUND')
    expect(fastApiDetail.detail).toBe('Model does not exist')
  })

  it('maps generic upstream HTTP 400/422 rejections to PROVIDER_REJECTED instead of NETWORK_UNREACHABLE', () => {
    const generic400 = mapToAiUiError({
      code: 'PROVIDER_REJECTED',
      httpStatus: 400,
      detail: JSON.stringify({
        error: { type: 'invalid_request_error', message: 'Unsupported parameter: reasoning_effort' },
      }),
    })
    expect(generic400.code).toBe('PROVIDER_REJECTED')
    expect(generic400.title).toBe('AI Provider Rejected Request (HTTP 400)')
    expect(generic400.title).not.toContain('Could Not Reach')
    expect(generic400.detail).toBe('Unsupported parameter: reasoning_effort')
    expect(generic400.retryable).toBe(true)

    // Even if a legacy caller passes NETWORK_UNREACHABLE or BAD_REQUEST with HTTP 400, reclassify cleanly
    const legacy400 = mapToAiUiError({
      code: 'NETWORK_UNREACHABLE',
      httpStatus: 400,
      detail: JSON.stringify({ error: { message: 'Missing required session header' } }),
    })
    expect(legacy400.code).toBe('PROVIDER_REJECTED')
    expect(legacy400.title).toBe('AI Provider Rejected Request (HTTP 400)')
    expect(legacy400.detail).toBe('Missing required session header')

    const generic422 = mapToAiUiError({
      code: 'BAD_REQUEST',
      httpStatus: 422,
      detail: 'Unprocessable entity payload',
    })
    expect(generic422.code).toBe('PROVIDER_REJECTED')
    expect(generic422.title).toBe('AI Provider Rejected Request (HTTP 422)')
    expect(generic422.detail).toBe('Unprocessable entity payload')

    // Specific 400 subclasses must still resolve to their dedicated codes
    const vision400 = mapToAiUiError({
      code: 'PROVIDER_REJECTED',
      httpStatus: 400,
      detail: JSON.stringify({ error: { message: 'This model does not support image inputs' } }),
    })
    expect(vision400.code).toBe('VISION_UNSUPPORTED')

    // True network/502 failures remain NETWORK_UNREACHABLE
    const net502 = mapToAiUiError({
      code: 'NETWORK_UNREACHABLE',
      httpStatus: 502,
      detail: 'Bad Gateway',
    })
    expect(net502.code).toBe('NETWORK_UNREACHABLE')
    expect(net502.title).toBe('Could Not Reach AI Provider')
  })

  it('auto-picks Qwen/GLM flash models for opencode_go and falls back to gpt-5.4-mini for opencode', () => {
    expect(
      resolveEffectiveModel({
        provider: 'opencode_go',
        configuredModel: '',
        availableModels: [
          { id: 'kimi-k2.5', name: 'Kimi K2.5' },
          { id: 'glm-4.5-flash', name: 'GLM 4.5 Flash' },
          { id: 'qwen3-coder', name: 'Qwen 3 Coder' },
        ],
      }),
    ).toMatchObject({
      isAutomatic: true,
      modelId: 'glm-4.5-flash',
    })

    expect(
      resolveEffectiveModel({
        provider: 'opencode',
        configuredModel: '',
        availableModels: [{ id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini' }],
      }),
    ).toMatchObject({
      isAutomatic: true,
      modelId: 'gpt-5.4-mini',
    })

    expect(
      resolveEffectiveModel({
        provider: 'opencode',
        configuredModel: '',
        availableModels: [],
      }),
    ).toMatchObject({
      isAutomatic: true,
      modelId: 'gpt-5.4-mini',
    })
  })

  it('positions blueprint room labels at top-left interior with text-anchor="start" away from room center', () => {
    const rect: [number, number][] = [[0, 0], [5, 0], [5, 4], [0, 4]]
    const [lx, ly] = computeRoomLabelPosition(rect)
    expect(lx).toBeGreaterThan(0)
    expect(lx).toBeLessThan(1)
    expect(ly).toBeGreaterThan(0)
    expect(ly).toBeLessThan(1)

    // When a north-wall sensor sits at top-left (0.3, 0.18), label nudges below it while staying above center light
    const [nlx, nly] = computeRoomLabelPosition(
      rect,
      [
        { x: 0.3, y: 0.18 },
        { x: 2.5, y: 2.0 },
      ],
      'Living Room',
    )
    expect(nlx).toBeGreaterThan(0)
    expect(nlx).toBeLessThan(1)
    expect(nly).toBeGreaterThan(0.55)
    expect(nly).toBeLessThan(1.5)

    // L-shaped room missing top-left corner (0..2, 0..2) must still place label inside polygon
    const lShape: [number, number][] = [[2, 0], [5, 0], [5, 4], [0, 4], [0, 2], [2, 2]]
    const [llx, lly] = computeRoomLabelPosition(lShape)
    expect(llx).toBeGreaterThan(2)
    expect(llx).toBeLessThan(5)
    expect(lly).toBeGreaterThan(0)
    expect(lly).toBeLessThan(2)

    const svg = renderBlueprintSvgString({
      name: 'Test',
      walls: [],
      rooms: [{ id: 'r1', name: 'Living Room', points: rect }],
      openings: [],
      items: [{ id: 'i1', catalogId: 'ha_light_ceiling', name: 'Ceiling Light', x: 2.5, y: 2.0 }],
    })
    expect(svg).toContain('text-anchor="start"')
    expect(svg).toContain('dominant-baseline="hanging"')
    expect(svg).toContain('Living Room')
  })

  it('strips models/ prefix, filters Gemini noise models, and classifies Gemini array-wrapped 400 + Anthropic 529 errors', () => {
    const filtered = filterChatModels([
      { id: 'models/gemini-2.5-flash', name: 'Gemini 2.5 Flash', vision: true },
      { id: 'models/imagen-3.0-generate-002', name: 'Imagen 3' },
      { id: 'models/veo-2.0-generate-001', name: 'Veo 2' },
      { id: 'models/aqa', name: 'AQA' },
      { id: 'models/learnlm-2.0-flash', name: 'LearnLM' },
      { id: 'models/gemini-2.0-flash-exp-image-generation', name: 'Image Gen' },
      { id: 'models/gemini-robotics-er', name: 'Robotics' },
      { id: 'models/computer-use-preview', name: 'Computer Use' },
    ])
    expect(filtered.map((m) => m.id)).toEqual(['gemini-2.5-flash'])

    const geminiBadKey = mapToAiUiError({
      code: 'PROVIDER_REJECTED',
      httpStatus: 400,
      apiKeySource: 'in-app',
      detail: JSON.stringify([
        {
          error: {
            code: 400,
            message: 'API key not valid. Please pass a valid API key.',
            status: 'INVALID_ARGUMENT',
            details: [{ reason: 'API_KEY_INVALID' }],
          },
        },
      ]),
    })
    expect(geminiBadKey.code).toBe('AUTH_INVALID')
    expect(geminiBadKey.detail).toContain('API key not valid')

    const anthropicOverloaded = mapToAiUiError({
      code: 'NETWORK_UNREACHABLE',
      httpStatus: 529,
      detail: JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }),
    })
    expect(anthropicOverloaded.code).toBe('RATE_LIMITED')
    expect(anthropicOverloaded.retryable).toBe(true)

    const anthAutoLive = resolveEffectiveModel({
      provider: 'anthropic',
      configuredModel: '',
      availableModels: [
        { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', vision: true },
        { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', vision: true },
        { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', vision: true },
      ],
    })
    expect(anthAutoLive.modelId).toBe('claude-sonnet-5-5')

    const anthAutoFallback = resolveEffectiveModel({
      provider: 'anthropic',
      configuredModel: '',
      availableModels: [],
    })
    expect(anthAutoFallback.modelId).toBe('claude-sonnet-4-6')
  })
})
