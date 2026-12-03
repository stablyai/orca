export const WORKER_LIFECYCLE_RESPONSE_BYTES = 48 * 1024
export const WORKER_LIFECYCLE_MESSAGE_BYTES = 40 * 1024

export function serializedByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}

export function workerLifecycleMailMessage(message: {
  id: string
  body: string
  type?: string
  subject?: string
  thread_id?: string | null
  created_at?: string
}) {
  const result = {
    id: message.id,
    type: message.type,
    subject: message.subject,
    body: message.body,
    threadId: message.thread_id ?? null,
    createdAt: message.created_at
  }
  if (serializedByteLength(result) <= WORKER_LIFECYCLE_MESSAGE_BYTES) {
    return result
  }
  return {
    id: message.id,
    type: message.type,
    body: 'Message omitted from this bounded channel. Ask the Coordinator to send shorter messages using this message ID. The original remains stored in Orca.',
    threadId: message.thread_id && message.thread_id.length <= 128 ? message.thread_id : null,
    createdAt: message.created_at,
    contentOmitted: true,
    originalBytes: serializedByteLength(result)
  }
}

export function isWorkerLifecycleQuestion(payload: string | null): boolean {
  try {
    const parsed: unknown = payload ? JSON.parse(payload) : null
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'responseTransport' in parsed &&
      parsed.responseTransport === 'worker_lifecycle_v1'
    )
  } catch {
    return false
  }
}
