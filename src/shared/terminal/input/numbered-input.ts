export type NumberedInput = { stream: string; seq: number; shell: string; resumed?: boolean }

export type InputAck = {
  stream: string
  shell: string
  applied: number
  reason?:
    | 'gap'
    | 'unknown'
    | 'other-shell'
    | 'closed'
    | 'not-ready'
    | 'unsupported'
    | 'paused'
    | 'refused'
}

export function isInputAck(value: object): value is InputAck {
  return (
    'stream' in value &&
    typeof value.stream === 'string' &&
    'shell' in value &&
    typeof value.shell === 'string' &&
    'applied' in value &&
    typeof value.applied === 'number'
  )
}

export type InputReply = (ack: InputAck) => void

export function isNumberedInput(value: Partial<NumberedInput>): value is NumberedInput {
  return (
    typeof value?.stream === 'string' &&
    value.stream.length > 0 &&
    value.stream.length <= 128 &&
    typeof value.shell === 'string' &&
    value.shell.length > 0 &&
    value.shell.length <= 128 &&
    typeof value.seq === 'number' &&
    Number.isSafeInteger(value.seq) &&
    value.seq > 0 &&
    (value.resumed === undefined || typeof value.resumed === 'boolean')
  )
}
