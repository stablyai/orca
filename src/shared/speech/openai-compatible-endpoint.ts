const TRANSCRIPTION_PATH = '/audio/transcriptions'
const SPEECH_PATH = '/audio/speech'

/** Accepts a base like `https://api.groq.com/openai/v1` or the full transcriptions URL. */
export function openAiCompatibleTranscriptionUrl(baseUrl: string): string {
  return openAiCompatibleUrl(baseUrl, TRANSCRIPTION_PATH)
}

/** Text to speech: accepts a base like `http://studio:8880/v1` or the full speech URL. */
export function openAiCompatibleSpeechUrl(baseUrl: string): string {
  return openAiCompatibleUrl(baseUrl, SPEECH_PATH)
}

function openAiCompatibleUrl(baseUrl: string, endpointPath: string): string {
  let url: URL
  try {
    url = new URL(baseUrl.trim())
  } catch {
    throw new Error('Enter a full base URL, such as https://api.groq.com/openai/v1')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The base URL must start with https:// or http://')
  }
  // fetch refuses these, and its error would echo the password.
  if (url.username || url.password) {
    throw new Error('Put the key in the API Key field, not in the base URL')
  }
  // A linear scan: /\/+$/ backtracks quadratically on long slash runs, and this runs per keystroke.
  const pathname = url.pathname
  let end = pathname.length
  while (end > 0 && pathname[end - 1] === '/') {
    end--
  }
  const path = pathname.slice(0, end)
  // Never sent, so two URLs differing only here are one endpoint and keep one saved key.
  url.hash = ''
  url.pathname = path.endsWith(endpointPath) ? path : `${path}${endpointPath}`
  return url.toString()
}

/** Whether a saved key may be reused: both base URLs must reach the same valid endpoint. */
export function isSameOpenAiCompatibleEndpoint(savedBaseUrl: string, baseUrl: string): boolean {
  try {
    return (
      openAiCompatibleTranscriptionUrl(savedBaseUrl) === openAiCompatibleTranscriptionUrl(baseUrl)
    )
  } catch {
    return false
  }
}

/** Whether two speech URLs name one endpoint, so the saved key may go to the new one. */
export function isSameOpenAiCompatibleSpeechEndpoint(
  savedBaseUrl: string,
  baseUrl: string
): boolean {
  try {
    return openAiCompatibleSpeechUrl(savedBaseUrl) === openAiCompatibleSpeechUrl(baseUrl)
  } catch {
    return false
  }
}
