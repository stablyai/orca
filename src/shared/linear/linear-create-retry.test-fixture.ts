import type { LinearCreateRequest } from './agent-access'

// Links the CLI and runtime halves of the retry test, which no single TypeScript project can import together.
export const OMITTED_LABELS_RETRY_REQUEST: LinearCreateRequest = {
  title: 'Title',
  parentCurrent: false,
  useDefaultTemplate: false,
  writeId: '11111111-1111-4111-8111-111111111111'
}
