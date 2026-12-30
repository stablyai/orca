// One conversation of Codex's app-server protocol.
import { randomUUID } from 'node:crypto'
import { asObject, asText, contentText, type JsonObject } from './json-lines.ts'
import { RpcError, type RpcServer } from './json-rpc.ts'
import { CODEX_FAILURES, codexToolEnd, codexToolItem } from './codex-items.ts'
import { grownContext } from './lab-wire.ts'
import type {
  Decision,
  LabWire,
  RunningTool,
  StreamedText,
  TaskEnd,
  TurnEnd,
  WireHost,
  WireLane
} from './lab-wire.ts'

const CONTEXT_WINDOW = 272_000

export type CodexThread = {
  ownsWorker: (threadId: string) => boolean
  /** Undefined when this method is not simulated. */
  answer: (method: string, params: JsonObject) => JsonObject | undefined
}

type Turn = { threadId: string; id: string; startedAt: number }

const seconds = (ms: number): number => Math.round(ms / 1000)

export function createCodexWire({
  rpc,
  host,
  chatId,
  threadId,
  workspace,
  onTurnFinished,
  model
}: {
  rpc: RpcServer
  host: WireHost
  chatId: string
  threadId: string
  workspace: string
  onTurnFinished: (threadId: string, id: string, status: string) => void
  model: string
}): { wire: LabWire; thread: CodexThread } {
  let turn: Turn | null = null
  let nextTurnId = randomUUID()
  let tokens = 24_000
  let goal: JsonObject | null = null
  const workers = new Map<string, Turn>()
  /** Background commands by process id; the value is the item Orca knows them by. */
  const terminals = new Map<string, string>()
  const prompts = new Map<number, JsonObject>()
  /** A steered message shows after the sentence being said. */
  let speaking = false
  const heardMeanwhile: { id: string; content: unknown }[] = []

  const notify = rpc.notify
  const item = (phase: 'started' | 'completed', at: Turn, body: JsonObject): void =>
    notify(`item/${phase}`, {
      threadId: at.threadId,
      turnId: at.id,
      [`${phase}AtMs`]: Date.now(),
      item: body
    })
  const turnBody = (at: Turn, fields: JsonObject): JsonObject => ({
    id: at.id,
    items: [],
    itemsView: 'notLoaded',
    status: 'inProgress',
    error: null,
    startedAt: seconds(at.startedAt),
    completedAt: null,
    durationMs: null,
    ...fields
  })
  const startTurn = (thread: string, id: string): Turn => {
    const started = { threadId: thread, id, startedAt: Date.now() }
    notify('thread/status/changed', {
      threadId: thread,
      status: { type: 'active', activeFlags: [] }
    })
    notify('turn/started', { threadId: thread, turn: turnBody(started, {}) })
    return started
  }
  const finishTurn = (at: Turn, status: string, error: JsonObject | null): void => {
    const now = Date.now()
    if (at.threadId === threadId) {
      onTurnFinished(threadId, at.id, status)
    }
    notify('turn/completed', {
      threadId: at.threadId,
      turn: turnBody(at, {
        status,
        error,
        completedAt: seconds(now),
        durationMs: now - at.startedAt
      })
    })
    notify('thread/status/changed', { threadId: at.threadId, status: { type: 'idle' } })
  }
  const running = (): Turn => {
    if (!turn) {
      throw new Error('Codex only works inside a turn.')
    }
    return turn
  }

  const lane = (at: () => Turn): WireLane => {
    const stream = (kind: 'agentMessage' | 'reasoning'): StreamedText => {
      const where = at()
      const id = `${kind}_${randomUUID()}`
      const body = (text: string): JsonObject =>
        kind === 'agentMessage'
          ? { type: kind, id, text }
          : { type: kind, id, summary: text ? [text] : [], content: [] }
      let said = ''
      speaking ||= where === turn
      item('started', where, body(''))
      return {
        append: (delta) => {
          said += delta
          notify(
            kind === 'agentMessage' ? 'item/agentMessage/delta' : 'item/reasoning/summaryTextDelta',
            {
              threadId: where.threadId,
              turnId: where.id,
              itemId: id,
              delta,
              ...(kind === 'reasoning' ? { summaryIndex: 0 } : {})
            }
          )
        },
        end: () => {
          item('completed', where, body(said))
          if (where === turn) {
            speaking = false
            heardMeanwhile.splice(0).forEach(echo)
          }
        }
      }
    }
    return {
      text: () => stream('agentMessage'),
      thought: () => stream('reasoning'),
      tool: (call) => {
        const where = at()
        const startedAt = Date.now()
        const id = `call_${randomUUID()}`
        const body = { id, status: 'inProgress', ...codexToolItem(call, workspace) }
        item('started', where, body)
        return {
          id,
          append: (delta) =>
            notify('item/commandExecution/outputDelta', {
              threadId: where.threadId,
              turnId: where.id,
              itemId: id,
              delta
            }),
          end: (result) =>
            item('completed', where, {
              ...body,
              ...codexToolEnd(body, result, Date.now() - startedAt)
            })
        }
      }
    }
  }
  const main = lane(running)

  const ask = async (method: string, params: JsonObject): Promise<JsonObject> => {
    const { id, answer } = rpc.ask(method, { threadId, turnId: running().id, ...params })
    prompts.set(id, { decision: 'cancel' })
    const reply = await answer
    prompts.delete(id)
    notify('serverRequest/resolved', { threadId, requestId: id })
    return reply
  }
  const publishTokens = (): void => {
    if (turn) {
      notify('thread/tokenUsage/updated', {
        threadId,
        turnId: turn.id,
        tokenUsage: {
          total: { totalTokens: tokens },
          last: { totalTokens: tokens },
          modelContextWindow: CONTEXT_WINDOW
        }
      })
    }
  }
  const setGoal = (objective: string | null): void => {
    const now = seconds(Date.now())
    goal = objective
      ? {
          threadId,
          objective,
          status: 'active',
          tokenBudget: null,
          tokensUsed: 0,
          timeUsedSeconds: 0,
          createdAt: now,
          updatedAt: now
        }
      : null
    if (goal) {
      notify('thread/goal/updated', { threadId, turnId: null, goal })
    } else {
      notify('thread/goal/cleared', { threadId })
    }
  }
  const incoming = (params: JsonObject): void =>
    host.message({
      id: asText(params.clientUserMessageId) || randomUUID(),
      text: contentText(params.input),
      content: params.input
    })
  const echo = (message: { id: string; content: unknown }): void => {
    const body = {
      type: 'userMessage',
      id: randomUUID(),
      clientId: message.id,
      content: message.content
    }
    item('started', running(), body)
    item('completed', running(), body)
  }

  const answers: Record<string, (params: JsonObject) => JsonObject> = {
    'turn/start': (params) => {
      incoming(params)
      return { turn: { id: nextTurnId, status: 'inProgress', items: [], error: null } }
    },
    'turn/steer': (params) => {
      if (!turn) {
        throw new RpcError(-32600, 'no active turn to steer')
      }
      incoming(params)
      return { turnId: turn.id }
    },
    'turn/interrupt': (params) => {
      const target = asText(params.threadId)
      if (workers.has(target)) {
        host.stopTask(target)
      } else if (turn) {
        host.interrupt()
      } else {
        throw new RpcError(-32600, 'no active turn to interrupt')
      }
      return {}
    },
    'thread/backgroundTerminals/list': (params) => ({
      data:
        params.threadId === threadId
          ? [...terminals].map(([processId, itemId]) => ({ processId, itemId }))
          : [],
      nextCursor: null
    }),
    'thread/backgroundTerminals/terminate': (params) => {
      const itemId = terminals.get(asText(params.processId))
      if (itemId) {
        host.stopTask(itemId)
      }
      return { terminated: itemId !== undefined }
    },
    'thread/goal/get': () => ({ goal }),
    'thread/goal/set': (params) => {
      setGoal(asText(params.objective) || asText(goal?.objective))
      return { goal }
    },
    'thread/goal/clear': () => {
      setGoal(null)
      return { cleared: true }
    },
    'thread/settings/update': (params) => {
      const { threadId: _, ...threadSettings } = params
      notify('thread/settings/updated', { threadId, threadSettings: { model, ...threadSettings } })
      return {}
    }
  }

  const wire: LabWire = {
    agent: 'codex',
    chatId,
    main,
    openTurn: (message) => {
      turn = startTurn(threadId, nextTurnId)
      nextTurnId = randomUUID()
      if (message) {
        echo(message)
      }
    },
    steer: (message) => {
      if (speaking) {
        heardMeanwhile.push(message)
      } else {
        echo(message)
      }
      return true
    },
    closeTurn: (end: TurnEnd) => {
      const ending = running()
      tokens = grownContext(tokens, CONTEXT_WINDOW)
      publishTokens()
      if (end.outcome === 'failed') {
        const failure = end.failure && CODEX_FAILURES[end.failure]
        const error = {
          message: 'The simulated agent failed.',
          codexErrorInfo: 'other',
          ...failure,
          additionalDetails: null
        }
        notify('error', { threadId, turnId: ending.id, willRetry: false, error })
        finishTurn(ending, 'failed', error)
      } else {
        finishTurn(ending, end.outcome, null)
      }
      turn = null
    },
    subagent: ({ name, prompt }) => {
      const parent = running()
      const child = randomUUID()
      const spawn = `call_${randomUUID()}`
      const path = `/root/${name.toLowerCase().replaceAll(/[^a-z0-9]+/g, '_')}`
      const call = (status: string, childStatus: string | null): JsonObject => ({
        type: 'collabAgentToolCall',
        id: spawn,
        tool: 'spawnAgent',
        status,
        senderThreadId: threadId,
        receiverThreadIds: childStatus ? [child] : [],
        prompt,
        model,
        reasoningEffort: 'medium',
        agentsStates: childStatus ? { [child]: { status: childStatus, message: null } } : {}
      })
      item('started', parent, call('inProgress', null))
      item('completed', parent, call('completed', 'running'))
      const activity = {
        type: 'subAgentActivity',
        id: `activity_${randomUUID()}`,
        kind: 'started',
        agentThreadId: child,
        agentPath: path,
        model,
        reasoningEffort: 'medium'
      }
      item('started', parent, activity)
      item('completed', parent, activity)
      const work = startTurn(child, randomUUID())
      workers.set(child, work)
      const childLane = lane(() => work)
      return {
        id: child,
        lane: childLane,
        progress: (_activity, total) =>
          notify('thread/tokenUsage/updated', {
            threadId: child,
            turnId: work.id,
            tokenUsage: {
              total: { totalTokens: total },
              last: { totalTokens: total },
              modelContextWindow: CONTEXT_WINDOW
            }
          }),
        end: (end: TaskEnd, result) => {
          workers.delete(child)
          if (end === 'completed') {
            const report = childLane.text()
            report.append(result)
            report.end()
          }
          finishTurn(
            work,
            end === 'stopped' ? 'interrupted' : end,
            end === 'failed'
              ? { message: result, codexErrorInfo: 'other', additionalDetails: null }
              : null
          )
        }
      }
    },
    background: ({ command }) => {
      const where = running()
      const startedAt = Date.now()
      const id = `call_${randomUUID()}`
      const processId = String(10_000 + Math.floor(Math.random() * 80_000))
      const body = {
        ...codexToolItem({ tool: 'command', command }, workspace),
        id,
        processId,
        source: 'unifiedExecStartup',
        status: 'inProgress'
      }
      let output = ''
      terminals.set(processId, id)
      item('started', where, body)
      return {
        id,
        append: (delta) => {
          output += delta
          notify('item/commandExecution/outputDelta', {
            threadId,
            turnId: where.id,
            itemId: id,
            delta
          })
        },
        end: (end) => {
          terminals.delete(processId)
          item('completed', where, {
            ...body,
            status: end === 'completed' ? 'completed' : 'failed',
            aggregatedOutput: output,
            exitCode: end === 'completed' ? 0 : end === 'failed' ? 1 : 137,
            durationMs: Date.now() - startedAt
          })
        }
      }
    },
    approve: async (tool: RunningTool, call): Promise<Decision> => {
      const edits = call.tool === 'edit' || call.tool === 'create'
      const reply = await ask(
        edits ? 'item/fileChange/requestApproval' : 'item/commandExecution/requestApproval',
        {
          itemId: tool.id,
          startedAtMs: Date.now(),
          reason: null,
          ...(edits
            ? { grantRoot: null }
            : {
                command: call.tool === 'command' ? call.command : call.tool,
                cwd: workspace,
                availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel']
              })
        }
      )
      const decision = asText(reply.decision)
      return decision.startsWith('accept') ? 'allow' : decision === 'cancel' ? 'cancel' : 'deny'
    },
    ask: async (questions) => {
      const reply = await ask('item/tool/requestUserInput', {
        itemId: `call_${randomUUID()}`,
        questions: questions.map(({ title, question, options }, index) => ({
          id: `q${index}`,
          header: title,
          question,
          isOther: true,
          isSecret: false,
          options: options.map(({ label, description }) => ({ label, description }))
        }))
      })
      const chosen = Object.values(asObject(reply.answers)).flatMap((entry) => {
        const { answers: picked } = asObject(entry)
        return Array.isArray(picked) ? picked.map(String) : []
      })
      return chosen.length > 0 ? chosen.join(', ') : null
    },
    // Orca has no plan approval for Codex, so no action here offers one.
    proposePlan: async () => 'deny',
    cancelPrompts: () => prompts.forEach((answer, id) => rpc.withdraw(id, answer)),
    plan: (steps) => {
      const status = { pending: 'pending', running: 'inProgress', done: 'completed' } as const
      notify('turn/plan/updated', {
        threadId,
        turnId: running().id,
        explanation: null,
        plan: steps.map((step) => ({ step: step.text, status: status[step.status] }))
      })
    },
    goal: setGoal,
    retry: (attempt, of) =>
      notify('error', {
        threadId,
        turnId: running().id,
        willRetry: true,
        error: {
          message: `Reconnecting... ${attempt}/${of}`,
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } },
          additionalDetails: 'stream disconnected before completion'
        }
      }),
    compact: () => {
      const where = running()
      const body = { type: 'contextCompaction', id: randomUUID() }
      item('started', where, body)
      return {
        end: () => {
          item('completed', where, body)
          tokens = 20_000
          publishTokens()
        }
      }
    },
    contextUsed: (percent) => {
      tokens = Math.round((CONTEXT_WINDOW * percent) / 100)
      publishTokens()
    }
  }
  return {
    wire,
    thread: {
      ownsWorker: (id) => workers.has(id),
      answer: (method, params) => answers[method]?.(params)
    }
  }
}
