import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../bots/sidebar/bot-sidebar-view'
import { normalizeBotFolderMirror } from '../bots/folders/bot-folder-mirror'
import { parseExecutionHostId } from '../execution-host/execution-host'
import { normalizeUsageMachine } from '../agent-usage/display/usage-machine'
import { isFeatureTipSeenId } from '../feature-education/feature-tips'
import { isFeatureInteractionId } from '../feature-education/interactions/feature-interactions'
import { isGitHistoryRefName } from '../git/history/git-history-revisions'
import { normalizeJiraQuickFilterState } from '../jira/jira-quick-filters'
import { normalizeJiraSavedFilterState } from '../jira/jira-saved-filters'
import { PendingRuntimeRepoRemovalSchema } from '../remote-runtime/host-catalog/pending-runtime-repo-removal'
import { AgentQuestionSchema } from '../rpc-contract/agent-questions/agent-questions-params'
import { KNOWN_STATUS_BAR_ITEM_SET } from '../rpc-contract/client-ui/client-ui-status-bar-params'
import {
  DEFAULT_STATUS_BAR_USAGE_FORMAT,
  STATUS_BAR_USAGE_PROVIDERS
} from '../status-bar/status-bar-usage-format'
import { isTopLevelView } from '../ui-chrome/top-level-view'
import { isFiniteNumber } from '../validation/finite-number'
import { isNonEmptyString as isNE } from '../validation/non-empty-string'
import * as G from '../validation/settings-object-guards'
import { salvageObjectEntries, type Salvager } from '../settings/desktop-settings-value-checks'
import { WORKTREE_CARD_PROPERTIES } from '../worktree/row-display/card-properties'

export type UiCheck = ((v: unknown, strict: boolean, st?: unknown) => boolean) & {
  salvage?: Salvager<unknown>
  carry?: (v: unknown, st: unknown) => unknown
}
export type SplitW<S extends string, A extends string = never> = S extends `${infer H} ${infer T}`
  ? SplitW<T, A | H>
  : A | S
type TableKey<S extends string, A extends string = never> = S extends `${infer H};${infer T}`
  ? TableKey<T, A | (H extends `${infer K}>${string}` ? SplitW<K> : never)>
  : A | (S extends `${infer K}>${string}` ? SplitW<K> : never)
type Spec = Readonly<Record<string, UiCheck>>

const own = G.ownValue
export const words = (s: string) => s.split(' ')
const m = (s: string, c: UiCheck): Spec => Object.fromEntries(words(s).map((k) => [k, c]))
const isBool = (v: unknown): v is boolean => typeof v === 'boolean'
const isStr = (v: unknown): v is string => typeof v === 'string'
const isNN = (v: unknown): boolean => isFiniteNumber(v) && v >= 0
const isPos = (v: unknown): boolean => isFiniteNumber(v) && v > 0
const isPosInt = (v: unknown): boolean => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const isHost = (v: unknown): boolean => isStr(v) && parseExecutionHostId(v)?.id === v
const oneOf = (...vals: readonly unknown[]): UiCheck => {
  const set = new Set(vals)
  return (v) => set.has(v)
}
const wrap = (skip: undefined | null, c: UiCheck): UiCheck =>
  Object.assign(
    (v: unknown, s: boolean, st?: unknown) => v === skip || c(v, s, st),
    c.salvage && {
      salvage: (v: unknown) => (v === skip ? { value: skip, repaired: false } : c.salvage!(v))
    },
    c.carry && { carry: (v: unknown, st: unknown) => (v === skip ? v : c.carry!(v, st)) }
  )
const opt = (c: UiCheck) => wrap(undefined, c)
const nil = (c: UiCheck) => wrap(null, c)
const or =
  (...cs: UiCheck[]): UiCheck =>
  (v, s, st) =>
    cs.some((c) => c(v, s, st))
const withSalvage = (check: UiCheck, salvage: Salvager<unknown>): UiCheck =>
  Object.assign(check, { salvage })
const ps = (check: UiCheck, fn: (v: unknown) => unknown): UiCheck =>
  withSalvage(check, (v) => (G.isActualPlainObject(v) ? { value: fn(v), repaired: true } : null))
const salvageOpaque = (val: unknown) => {
  const c = G.stripReservedDeep(val)
  return c === G.DROP_RESERVED ? null : c === val ? undefined : { value: c, repaired: true }
}

const entriesOk = (
  v: unknown,
  s: boolean,
  st0: unknown,
  get: (k: string) => UiCheck | undefined
) => {
  const st = G.isActualPlainObject(st0) ? st0 : undefined
  return (
    G.isActualPlainObject(v) &&
    Object.entries(v).every(([k, val]) => {
      const c = G.isReservedPrototypeKey(k) ? null : get(k)
      return (
        c !== null &&
        (c ? c(val, s, own(st, k)) : s ? G.isOpaqueEcho(val, st, k) : G.noReservedDeep(val))
      )
    })
  )
}

function obj(spec: Spec, fb?: Record<string, unknown>): UiCheck {
  const check: UiCheck = (v, s, st) =>
    entriesOk(v, s, st, (k) => own(spec, k)) &&
    G.isActualPlainObject(v) &&
    Object.entries(spec).every(([k, c]) => Object.hasOwn(v, k) || c(undefined, s))
  if (fb !== undefined) {
    check.salvage = (v) => {
      const res = salvageObjectEntries<Record<string, unknown>>(v, (k, val) => {
        const c = own(spec, k)
        if (!c) {
          return salvageOpaque(val)
        }
        if (c(val, false)) {
          return undefined
        }
        const s = c.salvage?.(val)
        return s
          ? { value: s.value, repaired: true }
          : Object.hasOwn(fb, k)
            ? { value: fb[k], repaired: true }
            : null
      })
      if (!res) {
        return null
      }
      let { value: out, repaired } = res
      for (const [k, c] of Object.entries(spec)) {
        if (!Object.hasOwn(out, k) && !c(undefined, false)) {
          if (!Object.hasOwn(fb, k)) {
            return null
          }
          out = out === v ? { ...out, [k]: fb[k] } : Object.assign(out, { [k]: fb[k] })
          repaired = true
        }
      }
      return { value: out, repaired }
    }
  }
  return check
}

function rec(keyCheck: (k: string) => boolean, valCheck: UiCheck, allowOpaque = false): UiCheck {
  const check: UiCheck = (v, s, st) =>
    entriesOk(v, s, st, (k) => (keyCheck(k) ? valCheck : allowOpaque ? undefined : () => false))
  check.salvage = (v) =>
    salvageObjectEntries(v, (k, val) =>
      !keyCheck(k)
        ? allowOpaque
          ? salvageOpaque(val)
          : null
        : valCheck(val, false)
          ? undefined
          : (valCheck.salvage?.(val) ?? null)
    )
  return check
}

function arr(
  itemCheck: UiCheck,
  opts?: { keyFn?: (row: unknown) => string | undefined; dedupe?: boolean; emptyAsNull?: boolean }
): UiCheck {
  const check: UiCheck = (v, s, st) => {
    const rows = Array.isArray(st) ? st : undefined
    const kf = opts?.keyFn
    const byKey = s && kf && rows ? new Map(rows.map((r) => [kf(r), r] as const)) : undefined
    return G.denseEvery(v, (it, i) => {
      const k = byKey && kf ? kf(it) : undefined
      return itemCheck(it, s, byKey ? (k === undefined ? undefined : byKey.get(k)) : rows?.[i])
    })
  }
  check.salvage = (v) => {
    if (!Array.isArray(v)) {
      return null
    }
    const kept: unknown[] = []
    const seen = opts?.dedupe ? new Set<unknown>() : null
    let repaired = false
    for (let i = 0; i < v.length; i += 1) {
      const item = Object.hasOwn(v, i)
        ? itemCheck(v[i], false)
          ? v[i]
          : itemCheck.salvage?.(v[i])?.value
        : undefined
      if (item === undefined || seen?.has(item)) {
        repaired = true
      } else {
        repaired ||= item !== v[i]
        seen?.add(item)
        kept.push(item)
      }
    }
    return { value: opts?.emptyAsNull && kept.length === 0 ? null : kept, repaired }
  }
  return check
}

const strArr = arr(isStr)
const CARD_PROPS: ReadonlySet<string> = new Set(WORKTREE_CARD_PROPERTIES)
const ATOMS: Record<string, UiCheck> = {
  b: isBool,
  s: isStr,
  ne: isNE,
  f: isFiniteNumber,
  p: isPos,
  nn: isNN,
  pi: isPosInt,
  ni: (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0,
  fr: (v) => isFiniteNumber(v) && v > 0 && v <= 1,
  h: isHost,
  t: (v) => v === true,
  u: (v) => v === undefined,
  sa: strArr,
  nh: nil(arr(isHost, { emptyAsNull: true })),
  ps: rec(isNE, isNN),
  bm: rec(isNE, isBool),
  sm: rec(isNE, isStr),
  cf: rec(isNE, oneOf('open', 'folded')),
  sb: arr((v) => isStr(v) && KNOWN_STATUS_BAR_ITEM_SET.has(v), { dedupe: true }),
  wc: arr((v) => isStr(v) && CARD_PROPS.has(v), { dedupe: true }),
  ft: arr(isFeatureTipSeenId, { dedupe: true }),
  bd: nil(obj({ x: isFiniteNumber, y: isFiniteNumber, width: isPos, height: isPos })),
  pa: nil(obj({ x: isFiniteNumber, y: isFiniteNumber })),
  av: isTopLevelView,
  op: (v) => isFiniteNumber(v) && v >= 0 && v <= 1,
  tp: oneOf(0, 1, 2),
  hs: (v) => v === 'all' || isHost(v),
  dg: (v) => isStr(v) && /^[0-9a-f]{64}$/.test(v)
}
const parseTok = (tok: string): UiCheck =>
  tok.endsWith('?')
    ? opt(parseTok(tok.slice(0, -1)))
    : tok[0] === '~'
      ? nil(parseTok(tok.slice(1)))
      : tok.endsWith('[]')
        ? arr(parseTok(tok.slice(0, -2)))
        : tok[0] === '='
          ? (v) => v === tok.slice(1)
          : tok.includes('|')
            ? oneOf(...tok.split('|'))
            : ATOMS[tok]
const shape = (desc: string, extra?: Spec): Spec => ({
  ...extra,
  ...Object.fromEntries(
    desc ? words(desc).map((e) => [e.split(':')[0], parseTok(e.split(':')[1])]) : []
  )
})
const spec = (desc: string, extra?: Spec, fb?: Record<string, unknown>): UiCheck =>
  obj(shape(desc, extra), fb)
const sfb = (desc: string, extra?: Spec, fb: Record<string, unknown> = {}): UiCheck =>
  spec(desc, extra, fb)
const table = <const S extends string>(
  s: TableKey<S> extends keyof PersistedUIState ? S : never
): Record<TableKey<S>, UiCheck> =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys are compile-time checked against keyof PersistedUIState.
  Object.fromEntries(
    s.split(';').flatMap((entry) => {
      const i = entry.indexOf('>')
      const d = entry.slice(i + 1)
      const c = d.includes(':') ? spec(d) : parseTok(d)
      return words(entry.slice(0, i)).map((k) => [k, c])
    })
  ) as Record<TableKey<S>, UiCheck>

const idKey = (r: unknown): string | undefined =>
  G.isActualPlainObject(r) && isNE(r.id) ? r.id : undefined
const pairKey =
  (a: string, b: string) =>
  (r: unknown): string | undefined =>
    G.isActualPlainObject(r) && isStr(r[a]) && isStr(r[b]) ? `${r[a]}\0${r[b]}` : undefined
const keyed = (sp: Spec, nested?: Record<string, Spec>): UiCheck =>
  Object.assign(arr(obj(sp), { keyFn: idKey }), {
    carry: (v: unknown, st: unknown) => G.carryRowsById(v, st, sp, nested)
  })

const hookEntry = sfb('contentHash:ne approvedAt:nn previousContentHashes:ne[]?')
const hookRepo = obj(
  {
    all: opt(spec('approvedAt:nn')),
    ...m('setup initialize refresh commands archive issueCommand vmRecipe', opt(hookEntry))
  },
  {}
)
const hookRepoSalvage = hookRepo.salvage!
const hookRepoNonEmpty = withSalvage(hookRepo, (v) => {
  const res = hookRepoSalvage(v)
  return res && G.isActualPlainObject(res.value) && Object.keys(res.value).length > 0 ? res : null
})
const petSprite = shape(
  'frameWidth:pi frameHeight:pi columns:pi rows:pi sheetWidth:pi sheetHeight:pi fps:p defaultAnimation:s?',
  { animations: opt(rec(isNE, spec('row:ni frames:pi frameDurationsMs:p[]?'))) }
)
const customPetsCheck = keyed(
  shape('id:ne fileName:ne mimeType:ne label:s kind:image|bundle? spriteFps:p?', {
    sprite: opt(obj(petSprite))
  }),
  { sprite: petSprite }
)
const pendingRemoval: UiCheck = (v, s, st) => {
  const sp = G.noReservedDeep(v) ? G.splitKnownKeys(v, PendingRuntimeRepoRemovalSchema.shape) : null
  return Boolean(
    sp &&
    PendingRuntimeRepoRemovalSchema.safeParse(sp.known).success &&
    isNN(sp.known.requestedAt) &&
    (!s || G.splitMatchesStored(sp, G.isActualPlainObject(st) ? st : undefined))
  )
}
const agentQuestion: UiCheck = (v) =>
  G.noReservedDeep(v) && AgentQuestionSchema.safeParse(v).success
const SNOOZE = 'until:nn revision:pi setAt:nn? returnedAt:nn? standing:s[]? seen:t? undone:t?'

export const SHARED_UI_OVERRIDES: Partial<Record<keyof PersistedUIState, UiCheck>> = {
  ...table(
    'sidebarWidth rightSidebarWidth markdownTocPanelWidth combinedDiffFileTreeWidth workspaceBoardColumnWidth nativeChatFontSize browserExtensionSidePanelWidth petSize sidekickSize>p;sidebarBotsHeight sidebarThreadsHeight>~p;visibleWorkspaceHostIds agentsVisibleHostIds botsVisibleHostIds>nh;acknowledgedAgentsByPaneKey activityClearedAtByPaneKey manuallyUnreadTurnsByPaneKey>ps;showDotfilesByWorktree notificationsMutedByWorktree>bm;activityBarOrder activityBarBotOrder activityBarHidden agentsFilterRepoIds botGroupItemsEverywhere activityMarkSeeds agentsCollapsedGroups filterRepoIds collapsedGroups setupScriptPromptDismissedRepoIds contextualToursSeenIds>sa;activeView>av;workspaceBoardOpacity>op;sidebarThreadsPosition>tp;lastUpdateCheckAt>~nn;windowBounds>bd;browserDevToolsDock>side:bottom|right bottomFraction:fr rightFraction:fr;workspaceHostScope>hs;workspaceHostOrder>h[];explorerDisplayRootByWorktree>sm;botChatFolds>cf;statusBarItems>sb;worktreeCardProperties>wc;featureTipsSeenIds>ft'
  ),
  customPets: customPetsCheck,
  customSidekicks: customPetsCheck,
  groupBy: withSalvage(oneOf('none', 'workspace-status', 'repo', 'pr-status'), (v) =>
    v === 'flat'
      ? { value: 'none', repaired: true }
      : v === 'parent'
        ? { value: 'repo', repaired: true }
        : null
  ),
  automationHostFilter: or(spec('kind:=all'), spec('kind:=host hostKey:ne')),
  manualRepoOrder: arr(spec('hostId:h repoId:ne'), { keyFn: pairKey('hostId', 'repoId') }),
  workspaceStatuses: keyed(shape('id:ne label:s color:s? icon:s?')),
  botSidebarView: sfb(
    'sortBy:manual|smart|recent|name hidePausedBots:b hideSleepingWorkers:b hideSleepingBots:b? hideSharedBots:b? hidePoppedOutBots:b?',
    {
      workerDisplay: opt(
        sfb(
          'projectBadge:b projectName:b agentIcon:b timestamp:b status:b',
          undefined,
          DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay
        )
      )
    },
    DEFAULT_BOT_SIDEBAR_VIEW
  ),
  botItemActivityMarks: rec(isNE, sfb('seen:nn? cleared:nn? unread:nn?')),
  statusBarUsageFormat: sfb(
    'template:s',
    { byProvider: opt(rec((k) => STATUS_BAR_USAGE_PROVIDERS.has(k), opt(isStr), true)) },
    DEFAULT_STATUS_BAR_USAGE_FORMAT
  ),
  gitGraphFiltersByWorktree: rec(
    isNE,
    (v) =>
      v === 'head' ||
      v === 'all' ||
      (Array.isArray(v) &&
        v.length <= 1000 &&
        G.denseEvery(v, (r) => isStr(r) && isGitHistoryRefName(r)))
  ),
  trustedOrcaHooks: rec(isNE, hookRepoNonEmpty),
  taskResumeState: sfb(
    'githubMode:items|project? githubItemsPreset:~s? githubItemsQuery:s? linearQuery:s? jiraQuery:s? linearMode:issues|projects|views|in-orca? linearPreset:assigned|created|all|completed? jiraPreset:assigned|reported|all|done?',
    {
      githubProjectHiddenFieldIdsByView: opt(rec(() => true, strArr)),
      linearContext: opt(sfb('kind:project|view id:s workspaceId:s model:issue|project?'))
    }
  ),
  workspaceCleanup: sfb(
    '',
    {
      dismissals: rec(
        isNE,
        sfb('worktreeId:s fingerprint:s dismissedAt:nn classifierVersion:pi executionHostId:h?')
      )
    },
    { dismissals: {} }
  ),
  featureInteractions: rec(
    isFeatureInteractionId,
    sfb('firstInteractedAt:nn interactionCount:pi?'),
    true
  )
}

const folderIcon = or(
  spec('type:=lucide name:ne'),
  spec('type:=emoji emoji:ne'),
  spec('type:=letters text:ne')
)

export const DESKTOP_ONLY_WRITABLE_UI_CHECKS = {
  botSidebarFolders: ps(
    obj({
      folders: arr(spec('id:ne name:ne folded:b keys:s[] color:s?', { icon: opt(folderIcon) }))
    }),
    normalizeBotFolderMirror
  ),
  pendingRuntimeRepoRemovals: arr(pendingRemoval, { keyFn: pairKey('environmentId', 'repoId') }),
  wslMovedSectionCollapsed: isBool,
  hiddenWslMovedProjectKeys: strArr,
  pinnedProjectIds: strArr,
  usageMachine: (v: unknown) => v === null || (isStr(v) && normalizeUsageMachine(v) === v)
} as const satisfies Partial<Record<keyof PersistedUIState, UiCheck>>

export const MAIN_ONLY_READ_ONLY_UI_CHECKS = {
  ...table(
    '_explorerDisplayRootMigrated _expandedWorktreeCardPropertiesDefaulted _jiraIssueWorktreeCardPropertyDefaulted _hostWorktreeCardPropertyDefaulted starNagCompleted onboardingSettled trayMinimizeNoticeShown windowFullScreen>b;starNagNextThreshold starNagCleanAgentRuns launchesSinceOnboardingClosed threadRecordsFloor>nn;starNagBaselineAgents starNagDeferredUntil>~nn;starNagAppVersion starNagAgentValueMomentAppVersion>~s;dashboardPopoutBounds>bd;petWindowAnchor>pa;onboardingLastLaunchId>s;mobileAnnouncementsSeen>sa'
  ),
  jiraSavedFilterState: ps(
    obj({ filters: arr(spec('id:ne name:ne jql:ne')), activeFilterId: nil(isStr) }),
    normalizeJiraSavedFilterState
  ),
  jiraQuickFilterState: ps(spec('statuses:s[]'), normalizeJiraQuickFilterState),
  teammateActivityMarks: rec(
    isNE,
    sfb(
      'acknowledgedAgentsByPaneKey:ps? activityClearedAtByPaneKey:ps? manuallyUnreadTurnsByPaneKey:ps?'
    )
  ),
  threadNotificationSnoozes: rec(
    isNE,
    or(
      isPosInt,
      spec(`${SNOOZE} cleared:t agent:s? provider:s?`),
      spec(
        `${SNOOZE} cleared:u sentAt:nn agent:ne promptAt:nn? faultAt:nn? promptId:dg? promptInteractionId:dg? provider:s? requests:s[]?`,
        { workerPrompts: opt(arr(spec('pane:s dispatch:s prompts:s[]?'))) }
      )
    )
  ),
  // Written only through agentQuestions.add and .clear; a malformed question is dropped on load.
  agentQuestions: arr(agentQuestion),
  threadRecords: rec(
    isNE,
    sfb('workspace:ne agent:ne pane:ne chat:s? provider:s? reopenedAt:nn?', {
      choice: opt(sfb('state:open|done|deleted at:nn turn:nn? doneAt:nn? returnedAt:nn?')),
      last: opt(sfb('title:s at:nn turn:nn? midTurn:t?'))
    })
  )
} as const satisfies Partial<Record<keyof PersistedUIState, UiCheck>>
