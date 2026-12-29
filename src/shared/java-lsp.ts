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
      buffer: string
      file: string
      text: string
      position: Position
      version: number
    }
export type JavaResult = {
  root?: string
  busy?: boolean
  completions?: CompletionItem[]
  hover?: Hover
  signature?: SignatureHelp
  fixes?: { title: string; edits: TextEdit[] }[]
}
export type JavaEvent =
  | { file: string; buffer: string; diagnostics: Diagnostic[]; version: number }
  | { released: string }
  | { refresh: true }
