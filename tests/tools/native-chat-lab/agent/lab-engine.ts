import type { LabCommand, LabState } from '../scenarios/lab-contract.ts'
import type {
  LabBackgroundRun,
  LabChat,
  LabFailure,
  LabReply,
  LabToolCall,
  LabToolRun,
  LabTurn,
  LabWorker,
  LabWorkerRun
} from '../scenarios/lab-script.ts'
import { LAB_ACTIONS } from '../scenarios/lab-actions.ts'
import { LAB_SCENARIOS } from '../scenarios/lab-scenarios.ts'
import { LabClock } from './lab-clock.ts'
import { LabRunningItems } from './lab-running-items.ts'
import { callLabel, chunksOf } from './lab-wording.ts'
import type {
  CreateLabWire,
  IncomingMessage,
  LabWire,
  TaskEnd,
  TurnEnd,
  WireLane
} from './lab-wire.ts'

const TEXT_CHUNK_MS = 30
const DEFAULT_RUN_MS = 2500

class TurnFailed extends Error {
  failure: LabFailure
  constructor(failure: LabFailure) {
    super(failure)
    this.failure = failure
  }
}

type Turn = {
  abort: AbortController
  replies: Set<Promise<void>>
  end: TurnEnd | null
  closed: Promise<void>
}

type ExpectedMessage = { text: string; reply: LabReply; done: () => void }

type EngineLinks = {
  publish: (state: LabState) => void
  send: (text: string, images: string[]) => void
  problem: (message: string) => void
  /** Settles once the panel's earlier commands are in, so the first message finds its script. */
  ready: Promise<void>
}

/** Runs scripts against one provider's wire: who is working, on what, and how the turn ends. */
export class LabEngine {
  #wire: LabWire
  #workspace: string
  #links: EngineLinks
  #clock = new LabClock()
  #items = new LabRunningItems(this.#clock, () => this.publish())
  #expected: ExpectedMessage[] = []
  #turn: Turn | null = null
  #speaking = new WeakMap<WireLane, Promise<void>>()
  #holdTurn = false
  #releaseHold: (() => void) | null = null
  #replyWith = 'short-reply'
  #scenario: string | null = null
  #publishing = false
  #openingSent = false

  constructor(createWire: CreateLabWire, workspace: string, links: EngineLinks) {
    this.#links = links
    this.#workspace = workspace
    this.#wire = createWire({
      message: (message) => void links.ready.then(() => this.#receive(message)),
      interrupt: () => this.#endTurn({ outcome: 'interrupted' }),
      stopTask: (id) => this.#items.settle(id, 'stopped')
    })
  }

  get chatId(): string {
    return this.#wire.chatId
  }

  publish(): void {
    // Joined: a script can change several things in one go.
    if (this.#publishing) {
      return
    }
    this.#publishing = true
    setImmediate(() => {
      this.#publishing = false
      this.#links.publish({
        agent: this.#wire.agent,
        chatId: this.#wire.chatId,
        status: this.#turn ? 'working' : 'idle',
        items: this.#items.list(),
        speed: this.#clock.speed,
        paused: this.#clock.paused,
        holdTurn: this.#holdTurn,
        autoFinish: this.#items.autoFinish,
        replyWith: this.#replyWith,
        scenario: this.#scenario
      })
    })
  }

  handle(command: LabCommand): void {
    switch (command.kind) {
      case 'scenario':
        this.#playScenario(command.id, command.openingSent)
        break
      case 'action':
        this.#runAction(command.id, command.openingSent)
        break
      case 'settle':
        this.#items.settle(command.itemId, command.outcome)
        break
      case 'speed':
        this.#clock.setSpeed(command.speed)
        break
      case 'pause':
        this.#clock.setPaused(command.paused)
        break
      case 'step':
        this.#clock.step()
        break
      case 'hold-turn':
        this.#holdTurn = command.on
        this.#releaseHold?.()
        break
      case 'auto-finish':
        this.#items.autoFinish = command.on
        break
      case 'reply-with':
        this.#replyWith = command.actionId
        break
      case 'end-turn':
        this.#endTurn(
          command.outcome === 'failed'
            ? { outcome: 'failed', failure: null }
            : { outcome: command.outcome }
        )
        break
    }
    this.publish()
  }

  #playScenario(id: string, openingSent: boolean): void {
    const scenario = LAB_SCENARIOS.find((entry) => entry.id === id)
    if (!scenario) {
      this.#links.problem(`No scenario is called "${id}".`)
      return
    }
    this.#scenario = id
    this.#openingSent = openingSent
    const chat: LabChat = {
      agent: this.#wire.agent,
      workspace: this.#workspace,
      user: (text, reply, options) => this.#sendAndReply(text, reply, options?.images ?? []),
      wake: (reply) => this.#runTurn(null, reply),
      wait: (ms) => this.#clock.sleep(ms),
      instantly: async (script) => {
        const { speed } = this.#clock
        this.#clock.setSpeed('instant')
        await script()
        this.#clock.setSpeed(speed)
      }
    }
    scenario
      .play(chat)
      .catch((error: unknown) => this.#links.problem(String(error)))
      .finally(() => {
        this.#scenario = null
        this.publish()
      })
  }

  #runAction(id: string, openingSent: boolean): void {
    const action = LAB_ACTIONS.find((entry) => entry.id === id)
    if (!action) {
      this.#links.problem(`No action is called "${id}".`)
    } else if (this.#turn) {
      this.#join(this.#turn, action.run)
    } else if (action.wakes && !openingSent) {
      void this.#runTurn(null, action.run)
    } else {
      this.#openingSent = openingSent
      void this.#sendAndReply(action.prompt, action.run, [])
    }
  }

  #sendAndReply(text: string, reply: LabReply, images: string[]): Promise<void> {
    return new Promise((done) => {
      this.#expected.push({ text, reply, done })
      if (this.#openingSent) {
        this.#openingSent = false
        return
      }
      this.#links.send(text, images)
    })
  }

  #receive(message: IncomingMessage): void {
    const index = this.#expected.findIndex((entry) => message.text.includes(entry.text))
    const [expected] = index === -1 ? [] : this.#expected.splice(index, 1)
    // An action's own words run that action, whether typed or sent again by Orca after a restart.
    const reply =
      expected?.reply ??
      (
        LAB_ACTIONS.find((action) => action.prompt === message.text) ??
        LAB_ACTIONS.find((action) => action.id === this.#replyWith)
      )?.run
    if (!reply) {
      return
    }
    const current = this.#turn
    if (!current) {
      void this.#runTurn(message, reply).then(expected?.done)
    } else if (this.#wire.steer(message)) {
      void this.#join(current, reply).then(expected?.done)
    } else {
      // This provider cuts the running turn short and answers the new message in a fresh one.
      this.#endTurn({ outcome: 'interrupted' })
      void current.closed.then(() => this.#runTurn(message, reply)).then(expected?.done)
    }
  }

  async #runTurn(message: IncomingMessage | null, reply: LabReply): Promise<void> {
    while (this.#turn) {
      await this.#turn.closed
    }
    let close = (): void => {}
    const turn: Turn = {
      abort: new AbortController(),
      replies: new Set(),
      end: null,
      closed: new Promise((resolve) => {
        close = resolve
      })
    }
    this.#turn = turn
    this.publish()
    this.#wire.openTurn(message)
    void this.#join(turn, reply)
    while (!turn.end && (turn.replies.size > 0 || this.#holdTurn)) {
      const released = new Promise<void>((resolve) => {
        this.#releaseHold = resolve
        turn.abort.signal.addEventListener('abort', () => resolve(), { once: true })
      })
      await Promise.race([...turn.replies, released])
    }
    // Interrupted calls settle first, so none is left running in a finished turn.
    turn.abort.abort()
    await Promise.allSettled(turn.replies)
    this.#wire.closeTurn(turn.end ?? { outcome: 'completed' })
    this.#turn = null
    close()
    this.publish()
  }

  #endTurn(end: TurnEnd): void {
    if (this.#turn && !this.#turn.end) {
      this.#turn.end = end
      this.#wire.cancelPrompts()
      this.#turn.abort.abort()
    }
  }

  #join(turn: Turn, reply: LabReply): Promise<void> {
    const running = reply(this.#turnScript(turn))
      .catch((error: unknown) => {
        if (error instanceof TurnFailed) {
          this.#endTurn({ outcome: 'failed', failure: error.failure })
        } else if (!turn.abort.signal.aborted) {
          this.#links.problem(String(error))
        }
      })
      .finally(() => turn.replies.delete(running))
    turn.replies.add(running)
    this.#releaseHold?.()
    return running
  }

  /** A model says one thing at a time, so overlapping scripts take turns to speak. */
  async #speak(lane: WireLane, speech: () => Promise<void>): Promise<void> {
    const before = this.#speaking.get(lane) ?? Promise.resolve()
    const mine = before.then(speech)
    this.#speaking.set(
      lane,
      mine.catch(() => {})
    )
    await mine
  }

  async #stream(lane: WireLane, kind: 'text' | 'thought', text: string, signal: AbortSignal) {
    await this.#speak(lane, async () => {
      if (signal.aborted) {
        return
      }
      const stream = lane[kind]()
      if (this.#clock.speed === 'instant') {
        stream.append(text)
      } else {
        for (const chunk of chunksOf(text)) {
          stream.append(chunk)
          await this.#clock.sleep(TEXT_CHUNK_MS, signal)
          if (signal.aborted) {
            break
          }
        }
      }
      stream.end()
    })
  }

  async #tool(
    lane: WireLane,
    call: LabToolCall,
    run: LabToolRun,
    signal: AbortSignal,
    started = lane.tool(call)
  ): Promise<void> {
    const output = run.output ?? ''
    const lines = run.stream ? output.split(/(?<=\n)/) : []
    const ms = run.ms ?? DEFAULT_RUN_MS
    const streaming = new AbortController()
    const streamed = (async () => {
      for (const line of lines) {
        await this.#clock.sleep(ms / (lines.length + 1), streaming.signal)
        if (streaming.signal.aborted) {
          return
        }
        started.append(line)
      }
    })()
    const outcome = await this.#items.run(
      {
        id: started.id,
        kind: call.tool === 'command' ? 'command' : 'tool',
        label: callLabel(call)
      },
      ms,
      run.fails ? 'failed' : 'done',
      signal
    )
    streaming.abort()
    await streamed
    const fails = outcome !== 'done'
    started.end({
      output: outcome === 'stopped' ? 'Interrupted' : output,
      fails,
      exitCode: fails ? run.exitCode || 1 : 0
    })
  }

  #workerScript(lane: WireLane, signal: AbortSignal): LabWorker {
    return {
      say: (markdown) => this.#stream(lane, 'text', markdown, signal),
      think: (text) => this.#stream(lane, 'thought', text, signal),
      wait: (ms) => this.#clock.sleep(ms, signal),
      tool: async (call, run = {}) => {
        // Joins the queue for a moment: a call never lands in the middle of a sentence.
        await this.#speak(lane, async () => {})
        if (!signal.aborted) {
          await this.#tool(lane, call, run, signal)
        }
      }
    }
  }

  async #subagent(
    run: LabWorkerRun,
    script: ((worker: LabWorker) => Promise<void>) | undefined,
    turnSignal: AbortSignal
  ): Promise<void> {
    const background = run.background ?? false
    const task = this.#wire.subagent({ name: run.name, prompt: run.prompt, background })
    const own = new AbortController()
    let tokens = 1200
    const worker = this.#workerScript(task.lane, own.signal)
    const working = script?.({
      ...worker,
      tool: async (call, toolRun) => {
        tokens += 2300
        task.progress(callLabel(call), tokens)
        await worker.tool(call, toolRun)
      }
    })
    const outcome = await this.#items.run(
      { id: task.id, kind: 'subagent', label: run.name },
      run.ms ?? 6000,
      run.ends === 'failed' ? 'failed' : 'done',
      background ? undefined : turnSignal
    )
    own.abort()
    await working
    const end: TaskEnd = outcome === 'done' ? 'completed' : outcome
    task.end(end, run.result ?? (end === 'completed' ? 'Finished.' : 'It stopped early.'))
  }

  async #background(run: LabBackgroundRun): Promise<void> {
    const task = this.#wire.background({
      command: run.command,
      description: run.description,
      monitor: run.monitor ?? false
    })
    if (run.output) {
      task.append(run.output)
    }
    const outcome = await this.#items.run(
      { id: task.id, kind: 'background', label: run.description },
      run.ms ?? 12_000,
      run.ends === 'failed' ? 'failed' : 'done'
    )
    task.end(outcome === 'done' ? 'completed' : outcome)
  }

  /** Background work reports back by itself; an idle agent wakes to mention it. */
  #detach(work: Promise<void>, label: string): void {
    void work.then(async () => {
      if (!this.#turn) {
        await this.#runTurn(null, (turn) => turn.say(`Background work ended: ${label}.`))
      }
    })
  }

  #turnScript(turn: Turn): LabTurn {
    const wire = this.#wire
    const { signal } = turn.abort
    const main = this.#workerScript(wire.main, signal)
    const onceQuiet = async (): Promise<void> => {
      await this.#speak(wire.main, async () => {})
      if (signal.aborted) {
        throw new Error('The turn is over.')
      }
    }
    return {
      ...main,
      agent: wire.agent,
      workspace: this.#workspace,
      subagent: async (run, script) => {
        await onceQuiet()
        const work = this.#subagent(run, script, signal)
        if (run.background) {
          this.#detach(work, run.name)
          return
        }
        await work
      },
      background: async (run) => {
        await onceQuiet()
        this.#detach(this.#background(run), run.description)
      },
      approve: async (call, run = {}) => {
        await onceQuiet()
        const started = wire.main.tool(call)
        const decision = await this.#items.waitingOnUser(
          `Approve: ${callLabel(call)}`,
          wire.approve(started, call)
        )
        if (decision === 'allow') {
          await this.#tool(wire.main, call, run, signal, started)
          return true
        }
        started.end({ output: 'The user did not allow this.', fails: true, exitCode: 1 })
        if (decision === 'cancel') {
          this.#endTurn({ outcome: 'interrupted' })
        }
        return false
      },
      ask: async (questions) => {
        await onceQuiet()
        const answer = await this.#items.waitingOnUser(
          `Question: ${questions[0]?.title ?? ''}`,
          wire.ask(questions)
        )
        return answer ?? 'no answer'
      },
      proposePlan: async (markdown) => {
        await onceQuiet()
        const decision = await this.#items.waitingOnUser(
          'Approve the plan',
          wire.proposePlan(markdown)
        )
        return decision === 'allow'
      },
      plan: async (steps) => {
        await onceQuiet()
        wire.plan(steps)
      },
      goal: async (objective) => {
        await onceQuiet()
        wire.goal(objective)
      },
      retry: async (attempts) => {
        await onceQuiet()
        for (let attempt = 1; attempt <= attempts && !signal.aborted; attempt += 1) {
          wire.retry(attempt, attempts)
          await main.wait(2500)
        }
      },
      compact: async () => {
        await onceQuiet()
        const compaction = wire.compact()
        await main.wait(3000)
        compaction.end()
      },
      contextUsed: async (percent) => {
        await onceQuiet()
        wire.contextUsed(percent)
      },
      crash: () =>
        new Promise<never>(() => {
          process.stderr.write('Simulated crash: the agent process exited.\n', () =>
            process.exit(1)
          )
        }),
      fail: async (failure) => {
        await this.#speak(wire.main, async () => {})
        throw new TurnFailed(failure)
      }
    }
  }
}
