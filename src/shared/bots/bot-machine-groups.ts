/** Where bots that no known machine claims are listed. */
export const OTHER_MACHINE_ID = 'other'
export const BOT_MACHINE_TITLE_LIMIT = 60
const MACHINE_LIMIT = 200
const OVERRIDE_LIMIT = 2000

type MachineChoice = { title?: string; folded?: boolean }

/** One person's Bots layout by machine. Machine ids are installation ids, the same from every client. */
export type BotMachineGroups = {
  /** When this copy was last edited; the newest copy wins between hosts. */
  updatedAt: number
  machines: Record<string, MachineChoice>
  /** Member key to the machine it is listed under. Never moves where the bot runs. */
  overrides: Record<string, string>
  order: string[]
}

export const EMPTY_BOT_MACHINE_GROUPS: BotMachineGroups = {
  updatedAt: 0,
  machines: {},
  overrides: {},
  order: []
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
}

/** A title as it is saved: trimmed, one line, at most the limit; empty means the machine's own name. */
export function botMachineTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const title = Array.from(value.replace(/\s+/g, ' ').trim()).slice(0, BOT_MACHINE_TITLE_LIMIT)
  return title.length ? title.join('') : undefined
}

function entriesOf(value: unknown): [string, unknown][] {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : []
}

/** Reads a stored or received copy, dropping anything malformed instead of refusing the rest. */
export function normalizeBotMachineGroups(raw: unknown): BotMachineGroups {
  const source: Record<string, unknown> = raw && typeof raw === 'object' ? { ...raw } : {}
  const machines: BotMachineGroups['machines'] = {}
  for (const [id, choice] of entriesOf(source.machines).slice(0, MACHINE_LIMIT)) {
    if (!validId(id)) {
      continue
    }
    const value: Record<string, unknown> = choice && typeof choice === 'object' ? { ...choice } : {}
    const title = botMachineTitle(value.title)
    const next: MachineChoice = {
      ...(title && { title }),
      ...(value.folded === true && { folded: true })
    }
    if (title || next.folded) {
      machines[id] = next
    }
  }
  const overrides: BotMachineGroups['overrides'] = {}
  for (const [key, machine] of entriesOf(source.overrides).slice(0, OVERRIDE_LIMIT)) {
    if (validId(key) && validId(machine)) {
      overrides[key] = machine
    }
  }
  const order: string[] = []
  for (const id of Array.isArray(source.order) ? source.order.slice(0, MACHINE_LIMIT) : []) {
    if (validId(id) && !order.includes(id)) {
      order.push(id)
    }
  }
  const at = source.updatedAt
  return {
    updatedAt: typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : 0,
    machines,
    overrides,
    order
  }
}

/** The newest edit among the copies each host keeps for this person. */
export function newestBotMachineGroups(copies: readonly unknown[]): BotMachineGroups {
  let newest = EMPTY_BOT_MACHINE_GROUPS
  for (const copy of copies) {
    const groups = normalizeBotMachineGroups(copy)
    if (groups.updatedAt > newest.updatedAt) {
      newest = groups
    }
  }
  return newest
}

/** A bot's or group chat's key: its own machine and id, so the same id on two machines is two members. */
export function botMachineMemberKey(homeMachineId: string | null | undefined, id: string): string {
  return `${homeMachineId || OTHER_MACHINE_ID}/${id}`
}

/** The machine a member is listed under: where the person moved it, else where it runs, else Other. */
export function effectiveBotMachine(
  groups: BotMachineGroups,
  homeMachineId: string | null | undefined,
  id: string
): string {
  return (
    groups.overrides[botMachineMemberKey(homeMachineId, id)] ?? (homeMachineId || OTHER_MACHINE_ID)
  )
}

export type BotMachineSection<T> = {
  id: string
  title: string
  /** True when the person named it; false while it shows the machine's own name. */
  titled: boolean
  folded: boolean
  running: number
  idle: number
  rows: T[]
}

type MachineFacts<T> = {
  /** The row's id on its own machine. */
  idOf: (row: T) => string
  /** The installation id of the machine the row runs on; null when unknown. */
  machineOf: (row: T) => string | null | undefined
  /** How many running and idle bots the row stands for: one for a bot, its members for a folder. */
  counts: (row: T) => { running: number; idle: number }
  /** The machine's own name, usually its hostname; null when this client does not know it. */
  nameOf: (machineId: string) => string | null | undefined
  otherTitle: string
}

/** Rows under one section per machine: its own machine unless the person moved it, unknown under Other.
 *  Rows keep their given order inside a section. Sections follow the saved order, then first appearance,
 *  with Other last. */
export function arrangeBotsByMachine<T>(
  rows: readonly T[],
  groups: BotMachineGroups,
  facts: MachineFacts<T>
): BotMachineSection<T>[] {
  const sections = new Map<string, BotMachineSection<T>>()
  const sectionFor = (id: string): BotMachineSection<T> => {
    let section = sections.get(id)
    if (!section) {
      const choice = groups.machines[id]
      const own = id === OTHER_MACHINE_ID ? facts.otherTitle : (facts.nameOf(id) ?? id.slice(0, 8))
      section = {
        id,
        title: choice?.title ?? own,
        titled: choice?.title !== undefined,
        folded: choice?.folded === true,
        running: 0,
        idle: 0,
        rows: []
      }
      sections.set(id, section)
    }
    return section
  }
  for (const row of rows) {
    const section = sectionFor(effectiveBotMachine(groups, facts.machineOf(row), facts.idOf(row)))
    section.rows.push(row)
    const { running, idle } = facts.counts(row)
    section.running += running
    section.idle += idle
  }
  const rank = new Map(groups.order.map((id, index) => [id, index]))
  const appearance = [...sections.keys()]
  const position = (id: string): number =>
    id === OTHER_MACHINE_ID && !rank.has(id)
      ? Number.MAX_SAFE_INTEGER
      : (rank.get(id) ?? groups.order.length + appearance.indexOf(id))
  return [...sections.values()].sort((a, b) => position(a.id) - position(b.id))
}

function touched(groups: BotMachineGroups, next: Partial<BotMachineGroups>, now: number) {
  // A clock behind the last edit must still win over it.
  return { ...groups, ...next, updatedAt: Math.max(now, groups.updatedAt + 1) }
}

function withChoice(
  groups: BotMachineGroups,
  machineId: string,
  change: MachineChoice,
  now: number
): BotMachineGroups {
  const { [machineId]: before, ...rest } = groups.machines
  const title = 'title' in change ? change.title : before?.title
  const folded = 'folded' in change ? change.folded : before?.folded
  if (title === before?.title && (folded === true) === (before?.folded === true)) {
    return groups
  }
  const choice: MachineChoice = { ...(title && { title }), ...(folded && { folded: true }) }
  return touched(
    groups,
    { machines: title || folded ? { ...rest, [machineId]: choice } : rest },
    now
  )
}

/** Names a machine's section; an empty or absent title goes back to the machine's own name. */
export function renameBotMachine(
  groups: BotMachineGroups,
  machineId: string,
  title: string | null,
  now: number
): BotMachineGroups {
  return withChoice(groups, machineId, { title: botMachineTitle(title) }, now)
}

export function foldBotMachine(
  groups: BotMachineGroups,
  machineId: string,
  folded: boolean,
  now: number
): BotMachineGroups {
  return withChoice(groups, machineId, { folded }, now)
}

/** Lists members under a machine. Moving one back under its own machine drops its override. */
export function moveBotsToMachine(
  groups: BotMachineGroups,
  members: readonly { key: string; homeMachineId: string | null | undefined }[],
  machineId: string,
  now: number
): BotMachineGroups {
  const overrides = { ...groups.overrides }
  let changed = false
  for (const { key, homeMachineId } of members) {
    const target = machineId === (homeMachineId || OTHER_MACHINE_ID) ? undefined : machineId
    if (overrides[key] === target) {
      continue
    }
    changed = true
    if (target) {
      overrides[key] = target
    } else {
      delete overrides[key]
    }
  }
  return changed ? touched(groups, { overrides }, now) : groups
}

/** Puts members back under the machines they run on. */
export function resetBotMachinePlacement(
  groups: BotMachineGroups,
  keys: readonly string[],
  now: number
): BotMachineGroups {
  const moved = keys.filter((key) => key in groups.overrides)
  if (!moved.length) {
    return groups
  }
  const overrides = { ...groups.overrides }
  for (const key of moved) {
    delete overrides[key]
  }
  return touched(groups, { overrides }, now)
}
