import { MAX_TIMER_DELAY_MS, isSafeTimerDelayMs } from '../../../shared/concurrency/timer-delay'
import {
  SKILL_INSTALL_RPC_ERROR_CODE,
  SkillInstallFailureSchema
} from '../../../shared/skills/installation/skill-install-failure'
import { TerminalUnavailableCauseSchema } from '../../../shared/terminal/runtime-policy/terminal-unavailable-cause'
import { TERMINAL_UNAVAILABLE_ERROR_CODE as TERMINAL_UNAVAILABLE_RPC_ERROR_CODE } from '../../../shared/remote-runtime/protocol/runtime-capability-degradation'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  RelayErrorCode,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse
} from '../wire/protocol'
import { DISPATCHER_CONTROL_QUEUE_MAX_BYTES } from '../writer/dispatcher-writer-admission'
import type { SinkWriteSettlement } from '../writer/dispatcher-writer-sink'
import {
  RELAY_TO_CLIENT_REQUEST_TIMEOUT_MS,
  RESPONSE_OVER_CAPACITY_MESSAGE,
  type RelayClient,
  type RequestContext
} from './dispatcher-contract'
import { RelayDispatcherFrameCodec } from './dispatcher-frame-codec'

export abstract class RelayDispatcherRpcRouting extends RelayDispatcherFrameCodec {
  requestPrimary(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number }
  ) {
    return this.requestClient(this.primaryClient.id, method, params, options)
  }

  requestAnyClient(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number; excludeClientId?: number }
  ): Promise<unknown> {
    const candidates = Array.from(this.clients.values()).filter(
      (client) => !client.closed && client.id !== options?.excludeClientId
    )
    // Why: prefer a real socket client over the synthetic primary so requests don't forward to a dead stdout.
    const target = candidates.find((client) => client !== this.primaryClient) ?? candidates[0]
    if (!target) {
      return Promise.reject(new Error('No owning Orca client is connected to the relay'))
    }
    return this.requestClient(target.id, method, params, options)
  }

  protected handleResponse(msg: JsonRpcResponse): void {
    const pending = this.pendingRelayRequests.get(msg.id)
    if (!pending) {
      return
    }
    clearTimeout(pending.timer)
    this.pendingRelayRequests.delete(msg.id)
    if (msg.error) {
      const error = new Error(msg.error.message) as Error & { code?: number; data?: unknown }
      error.code = msg.error.code
      error.data = msg.error.data
      pending.reject(error)
      return
    }
    pending.resolve(msg.result)
  }

  protected async handleRequest(client: RelayClient, req: JsonRpcRequest): Promise<void> {
    const handler = this.requestHandlers.get(req.method)
    if (!handler) {
      this.sendResponse(client, req.id, undefined, {
        code: -32601,
        message: `Method not found: ${req.method}`
      })
      return
    }

    // Why: snapshot generation before the await to detect if the client disconnected mid-flight.
    const gen = client.generation
    const { key: abortKey, controller: abortController } = this.requestAborts.create(
      client.id,
      req.id
    )
    const responseSettledHandlers = new Set<(result: SinkWriteSettlement) => void>()
    let responseSettled = false
    const settleResponse = (result: SinkWriteSettlement): void => {
      if (responseSettled) {
        return
      }
      responseSettled = true
      for (const callback of responseSettledHandlers) {
        try {
          callback(result)
        } catch (err) {
          process.stderr.write(
            `[relay] Response settlement callback failed: ${errorMessage(err)}\n`
          )
        }
      }
      responseSettledHandlers.clear()
      this.requestAborts.delete(abortKey)
    }
    const context: RequestContext = {
      clientId: client.id,
      isStale: () =>
        client.generation !== gen || !this.clients.has(client.id) || abortController.signal.aborted,
      signal: abortController.signal,
      sessionIdentity: client.sessionIdentity,
      onResponseSettled: (handler) => {
        if (responseSettled) {
          throw new Error('Response settlement callback registered after settlement')
        }
        responseSettledHandlers.add(handler)
      }
    }
    try {
      const result = await handler(req.params ?? {}, context)
      if (context.isStale()) {
        settleResponse({ ok: false, error: new Error('Relay request became stale') })
        return
      }
      const accepted = this.sendResponse(client, req.id, result, undefined, (settlement) => {
        settleResponse(
          context.isStale()
            ? { ok: false, error: new Error('Relay request became stale') }
            : settlement
        )
      })
      if (!accepted) {
        settleResponse({ ok: false, error: new Error('Relay response was not admitted') })
      }
    } catch (err) {
      if (context.isStale()) {
        settleResponse({ ok: false, error: new Error('Relay request became stale') })
        return
      }
      const message = errorMessage(err)
      const errorCode = (err as { code?: unknown }).code
      const capacityCodes: Record<string, number> = {
        git_grep_record_capacity: RelayErrorCode.GitGrepRecordCapacity,
        markdown_document_listing_capacity: RelayErrorCode.MarkdownListingCapacity,
        directory_listing_capacity: RelayErrorCode.DirectoryListingCapacity
      }
      const code =
        typeof errorCode === 'number'
          ? errorCode
          : typeof errorCode === 'string'
            ? (capacityCodes[errorCode] ?? -32000)
            : -32000
      // Allowlist and validate error data by code so handlers cannot leak arbitrary internals.
      const structured =
        errorCode === SKILL_INSTALL_RPC_ERROR_CODE
          ? SkillInstallFailureSchema.safeParse((err as { data?: unknown }).data)
          : errorCode === TERMINAL_UNAVAILABLE_RPC_ERROR_CODE
            ? TerminalUnavailableCauseSchema.safeParse((err as { data?: unknown }).data)
            : null
      const data = structured?.success === true ? structured.data : undefined
      const accepted = this.sendResponse(
        client,
        req.id,
        undefined,
        { code, message, ...(data === undefined ? {} : { data }) },
        (result) => {
          settleResponse({
            ok: false,
            error: result.ok ? new Error(message) : result.error
          })
        }
      )
      if (!accepted) {
        settleResponse({ ok: false, error: new Error('Relay error response was not admitted') })
      }
    }
  }

  protected handleNotification(client: RelayClient, notif: JsonRpcNotification): void {
    if (notif.method === 'rpc.cancel') {
      const id = Number((notif.params ?? {}).id)
      const controller = this.requestAborts.get(client.id, id)
      controller?.abort()
      return
    }
    const handler = this.notificationHandlers.get(notif.method)
    if (handler) {
      const gen = client.generation
      handler(notif.params ?? {}, {
        clientId: client.id,
        isStale: () => client.generation !== gen || !this.clients.has(client.id),
        sessionIdentity: client.sessionIdentity,
        onResponseSettled: () => {
          throw new Error('Notifications do not have response publication fences')
        }
      })
    }
  }

  protected sendResponse(
    client: RelayClient,
    id: number,
    result?: unknown,
    error?: { code: number; message: string; data?: unknown },
    onSettled: (result: SinkWriteSettlement) => void = () => {}
  ): boolean {
    const msg: JsonRpcResponse = {
      jsonrpc: '2.0',
      id,
      ...(error ? { error } : { result: result ?? null })
    }
    const frame = this.prepareFrame(msg)
    const lane =
      frame.frameBytes > DISPATCHER_CONTROL_QUEUE_MAX_BYTES ? 'legacy-response' : 'control'
    // Reject response admission softly: one listing must not close every pane when the shared control budget is full.
    // Return a capacity error to that request; replay and control notifications retain fatal admission.
    const accepted = this.enqueuePreparedFrame(client, frame, lane, onSettled, 'reject')
    if (accepted) {
      return true
    }
    // Fail only the oversized request; rejected enqueue never settles, leaving the substitute exactly one settlement.
    return this.enqueuePreparedFrame(
      client,
      this.prepareFrame({
        jsonrpc: '2.0',
        id,
        error: {
          code: RelayErrorCode.ResponseOverCapacity,
          message: RESPONSE_OVER_CAPACITY_MESSAGE
        }
      }),
      'control',
      // A delivered capacity error is not a delivered result; settlement fences must record failure.
      (settlement) =>
        onSettled(
          settlement.ok
            ? { ok: false, error: new Error(RESPONSE_OVER_CAPACITY_MESSAGE) }
            : settlement
        ),
      // If even the small error cannot fit, let the request time out rather than close every pane.
      'reject'
    )
  }

  private requestClient(
    clientId: number,
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number }
  ): Promise<unknown> {
    const client = this.clients.get(clientId)
    if (this.disposed || !client || client.closed) {
      return Promise.reject(new Error('Relay client is not connected'))
    }
    const timeoutMs = options?.timeoutMs ?? RELAY_TO_CLIENT_REQUEST_TIMEOUT_MS
    if (!isSafeTimerDelayMs(timeoutMs)) {
      return Promise.reject(
        new Error(`Request timeout must be an integer between 0 and ${MAX_TIMER_DELAY_MS}ms`)
      )
    }
    const id = this.nextRequestId++
    const msg: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {})
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRelayRequests.delete(id)
        reject(new Error(`Request "${method}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pendingRelayRequests.set(id, { resolve, reject, timer })
      if (!this.enqueueFrame(client, msg, 'control', () => {}, 'reject')) {
        clearTimeout(timer)
        this.pendingRelayRequests.delete(id)
        reject(new Error(`Request "${method}" exceeded the relay control transport capacity`))
      }
    })
  }
}
