import { isSameSpeechEndpoint, parseSpeechBaseUrl } from './speech-base-url'

export const GROK_SPEECH_BASE_URL = 'https://api.grok.com'
export const GROK_SPEECH_MODEL = 'grok-voice-transcribe-2.0'

/** Accepts the host, `https://api.grok.com/v1` or the full `/v1/stt` URL. */
export function grokTranscriptionUrl(baseUrl: string): string {
  const { url, path } = parseSpeechBaseUrl(baseUrl, GROK_SPEECH_BASE_URL)
  url.pathname = `${path.replace(/\/v1(?:\/stt)?$/, '')}/v1/stt`
  return url.toString()
}

export function isSameGrokSpeechEndpoint(savedBaseUrl: string, baseUrl: string): boolean {
  return isSameSpeechEndpoint(grokTranscriptionUrl, savedBaseUrl, baseUrl)
}
