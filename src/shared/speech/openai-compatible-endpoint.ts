import { isSameSpeechEndpoint, parseSpeechBaseUrl } from './speech-base-url'

const TRANSCRIPTION_PATH = '/audio/transcriptions'

/** Accepts a base like `https://api.groq.com/openai/v1` or the full transcriptions URL. */
export function openAiCompatibleTranscriptionUrl(baseUrl: string): string {
  const { url, path } = parseSpeechBaseUrl(baseUrl, 'https://api.groq.com/openai/v1')
  url.pathname = path.endsWith(TRANSCRIPTION_PATH) ? path : `${path}${TRANSCRIPTION_PATH}`
  return url.toString()
}

export function isSameOpenAiCompatibleEndpoint(savedBaseUrl: string, baseUrl: string): boolean {
  return isSameSpeechEndpoint(openAiCompatibleTranscriptionUrl, savedBaseUrl, baseUrl)
}
