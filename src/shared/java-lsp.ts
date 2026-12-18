import type {
  CompletionItem,
  Diagnostic,
  Hover,
  Position,
  SignatureHelp,
  TextEdit
} from 'vscode-languageserver-types'

export type JavaRequest =
  | { method: 'status' | 'choose' | 'disable' }
  | {
      method: 'sync' | 'close' | 'completion' | 'hover' | 'signature' | 'fixes'
      file: string
      text: string
      position: Position
      version: number
    }
export type JavaResult = {
  root?: string
  completions?: CompletionItem[]
  hover?: Hover
  signature?: SignatureHelp
  fixes?: { title: string; edits: TextEdit[] }[]
}
export type JavaEvent =
  | { file: string; diagnostics: Diagnostic[]; version?: number }
  | { refresh: true }
