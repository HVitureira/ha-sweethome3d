/**
 * Feature-detected Web Speech API wrapper for optional voice dictation.
 * Cleanly reports unsupported/denied states inside HA Ingress iframes or WebViews
 * so the mic button hides itself gracefully.
 */

interface SpeechRecognitionAlternativeLike {
  transcript: string
}

interface SpeechRecognitionResultLike {
  isFinal: boolean
  0: SpeechRecognitionAlternativeLike
}

interface SpeechRecognitionEventLike {
  resultIndex: number
  results: ArrayLike<SpeechRecognitionResultLike>
}

interface SpeechRecognitionInstanceLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as Record<string, unknown>
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition
  return typeof ctor === 'function' ? (ctor as SpeechRecognitionCtor) : null
}

export function isVoiceInputSupported(): boolean {
  return getSpeechRecognitionCtor() !== null
}

export interface VoiceSession {
  stop(): void
}

export function startVoiceDictation(callbacks: {
  lang?: string
  onInterim?: (text: string) => void
  onFinal: (text: string) => void
  onError?: (code: string) => void
  onEnd?: () => void
}): VoiceSession | null {
  const Ctor = getSpeechRecognitionCtor()
  if (!Ctor) return null

  const rec = new Ctor()
  rec.lang = callbacks.lang || navigator.language || 'en-US'
  rec.continuous = false
  rec.interimResults = true

  rec.onresult = (event) => {
    let interim = ''
    let finalText = ''
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i]
      const transcript = res[0]?.transcript ?? ''
      if (res.isFinal) {
        finalText += transcript
      } else {
        interim += transcript
      }
    }
    if (interim) callbacks.onInterim?.(interim)
    if (finalText) callbacks.onFinal(finalText.trim())
  }

  rec.onerror = (ev) => {
    callbacks.onError?.(ev.error || 'speech_error')
  }

  rec.onend = () => {
    callbacks.onEnd?.()
  }

  try {
    rec.start()
  } catch {
    callbacks.onError?.('not-allowed')
    return null
  }

  return {
    stop() {
      try {
        rec.stop()
      } catch {
        // ignore
      }
    },
  }
}
