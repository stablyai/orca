import type { SecretAtRestProtection } from '../../secure-storage/secret-at-rest-protection'
import type { DictationTranscriptSnapshot } from '../../speech/dictation/dictation-transcript'
import type {
  DictationVocabularySnapshot,
  DictationWorkspaceSymbolsResult
} from '../../speech/dictation/dictation-vocabulary-types'

export type OpenAiSpeechKeyStatus = {
  configured: boolean
  protection: SecretAtRestProtection | null
}

export type SpeechRpcResults = {
  /** The text so far comes only when it changed, or about once a second. */
  'speech.dictation.chunk': {
    dictationId: string
    audioLimitReached?: true
  } & Partial<DictationTranscriptSnapshot>
  'speech.dictation.finish': { dictationId: string; text: string }
  'speech.dictation.vocabulary': DictationVocabularySnapshot
  'speech.dictation.workspaceSymbols': DictationWorkspaceSymbolsResult
  'speech.openAiKey.clear': OpenAiSpeechKeyStatus
  'speech.openAiKey.set': OpenAiSpeechKeyStatus
  'speech.openAiKey.status': OpenAiSpeechKeyStatus
}
