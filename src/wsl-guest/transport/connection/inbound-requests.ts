import {
  SKILL_INSTALL_RPC_ERROR_CODE,
  SkillInstallFailureSchema
} from '../../../shared/skills/installation/skill-install-failure'
import { TerminalUnavailableCauseSchema } from '../../../shared/terminal/runtime-policy/terminal-unavailable-cause'
import { TERMINAL_UNAVAILABLE_ERROR_CODE } from '../../../shared/remote-runtime/protocol/runtime-capability-degradation'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  RelayErrorCode,
  prepareJsonRpcPayload,
  type JsonRpcRequest,
  type JsonRpcResponse
} from '../wire/protocol'
import { DISPATCHER_CONTROL_QUEUE_MAX_BYTES } from '../writer/dispatcher-writer-admission'
import { relayFrameBytes, type RelayLink } from './relay-link'

export type MethodHandler = (params: Record<string, unknown>) => Promise<unknown>

type RpcError = NonNullable<JsonRpcResponse['error']>

const CAPACITY_ERROR_CODES: Record<string, number> = {
  git_grep_record_capacity: RelayErrorCode.GitGrepRecordCapacity,
  markdown_document_listing_capacity: RelayErrorCode.MarkdownListingCapacity,
  directory_listing_capacity: RelayErrorCode.DirectoryListingCapacity
}

/** Requests the host makes of this guest. A cancelled request gets no response. */
export class InboundRequests {
  private readonly handlers = new Map<string, MethodHandler>()
  // Keyed by String(id): rpc.cancel sends 7 for a request the host may have sent as "7".
  private readonly inFlight = new Map<string, { cancelled: boolean }>()

  constructor(private readonly link: Pick<RelayLink, 'isClosed' | 'send'>) {}

  handle(method: string, handler: MethodHandler): void {
    this.handlers.set(method, handler)
  }

  cancel(id: unknown): void {
    const request = this.inFlight.get(String(Number(id)))
    if (request) {
      request.cancelled = true
    }
  }

  async answer({ id, method, params }: JsonRpcRequest): Promise<void> {
    const handler = this.handlers.get(method)
    if (!handler) {
      this.respond(id, { error: { code: -32601, message: `Method not found: ${method}` } })
      return
    }
    const key = String(id)
    const request = { cancelled: false }
    this.inFlight.set(key, request)
    const forget = (): void => {
      this.inFlight.delete(key)
    }
    const isAbandoned = (): boolean => request.cancelled || this.link.isClosed
    try {
      const result = await handler(params ?? {})
      if (isAbandoned()) {
        forget()
        return
      }
      this.respond(id, { result: result ?? null }, forget)
    } catch (err) {
      if (isAbandoned()) {
        forget()
        return
      }
      this.respond(id, { error: toRpcError(err) }, forget)
    }
  }

  private respond(
    id: number,
    outcome: { result: unknown } | { error: RpcError },
    onDone: () => void = () => {}
  ): void {
    const payload = prepareJsonRpcPayload({ jsonrpc: '2.0', id, ...outcome })
    const lane =
      relayFrameBytes(payload) > DISPATCHER_CONTROL_QUEUE_MAX_BYTES ? 'legacy-response' : 'control'
    if (this.link.send(payload, lane, onDone)) {
      return
    }
    // Fail only this request; if even the small error cannot fit, the host's own timeout covers it.
    const overCapacity = prepareJsonRpcPayload({
      jsonrpc: '2.0',
      id,
      error: {
        code: RelayErrorCode.ResponseOverCapacity,
        message: 'Relay response exceeded the bounded transport capacity'
      }
    })
    if (!this.link.send(overCapacity, 'control', onDone)) {
      onDone()
    }
  }
}

function toRpcError(err: unknown): RpcError {
  const thrown = typeof err === 'object' && err !== null ? err : {}
  const code = 'code' in thrown ? thrown.code : undefined
  const data = 'data' in thrown ? thrown.data : undefined
  return {
    code:
      typeof code === 'number'
        ? code
        : typeof code === 'string'
          ? (CAPACITY_ERROR_CODES[code] ?? -32000)
          : -32000,
    message: errorMessage(err),
    data: publicErrorData(code, data)
  }
}

/** Allowlist and validate error data by code so handlers cannot leak arbitrary internals. */
function publicErrorData(code: unknown, data: unknown): unknown {
  if (code === SKILL_INSTALL_RPC_ERROR_CODE) {
    return SkillInstallFailureSchema.safeParse(data).data
  }
  if (code === TERMINAL_UNAVAILABLE_ERROR_CODE) {
    return TerminalUnavailableCauseSchema.safeParse(data).data
  }
  return undefined
}
