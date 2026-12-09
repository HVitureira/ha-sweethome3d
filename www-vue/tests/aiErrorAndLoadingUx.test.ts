import { describe, it, expect } from 'vitest'
import { filterChatModels, mapToAiUiError, resolveEffectiveModel } from '../src/ai/errors'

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
})
