import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../bots/sidebar/bot-sidebar-view'
import { normalizeBotFolderMirror } from '../bots/folders/bot-folder-mirror'
import { parseExecutionHostId } from '../execution-host/execution-host'
import { normalizeUsageMachine } from '../agent-usage/display/usage-machine'
import { isFeatureTipSeenId } from '../feature-education/feature-tips'
import { isFeatureInteractionId } from '../feature-education/interactions/feature-interactions'
import { normalizeJiraQuickFilterState } from '../jira/jira-quick-filters'
import { normalizeJiraSavedFilterState } from '../jira/jira-saved-filters'
import { PendingRuntimeRepoRemovalSchema } from '../remote-runtime/host-catalog/pending-runtime-repo-removal'
import { MainOwnedUiUpdatesSchema } from '../backend/backend-desktop-core-contract'
import { KNOWN_STATUS_BAR_ITEM_SET } from '../rpc-contract/client-ui/client-ui-status-bar-params'
import { GitHistoryRefName } from '../rpc-contract/source-control/git-params'
import {
  DEFAULT_STATUS_BAR_USAGE_FORMAT,
  STATUS_BAR_USAGE_PROVIDERS
} from '../status-bar/status-bar-usage-format'
import { parseThreadRecords } from '../threads/thread-record'
import { isTopLevelView } from '../ui-chrome/top-level-view'
import { isFiniteNumber } from '../validation/finite-number'
import { isNonEmptyString } from '../validation/non-empty-string'
import * as G from '../validation/settings-object-guards'
import { salvageObjectEntries, type Salvager } from '../settings/desktop-settings-value-checks'
import { WORKTREE_CARD_PROPERTIES } from '../worktree/row-display/card-properties'

export type UiCheck = ((v: unknown, strict: boolean, st?: unknown) => boolean) & {
  salvage?: Salvager<unknown>
  carry?: (v: unknown, st: unknown) => unknown
}
type SplitW<S extends string, A extends string = never> = S extends `${infer H} ${infer T}`
  ? SplitW<T, A | H>
  : A | S
type Spec = Readonly<Record<string, UiCheck>>

const own = G.ownValue
export const words = (s: string) => s.split(' ')
const mapAny = (s: string, c: UiCheck): Spec => Object.fromEntries(words(s).map((k) => [k, c]))
const mapKeys = <const S extends string>(
  s: SplitW<S> extends keyof PersistedUIState ? S : never,
  c: UiCheck
): Record<SplitW<S>, UiCheck> =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys are compile-time checked against keyof PersistedUIState.
  mapAny(s, c) as Record<SplitW<S>, UiCheck>

const isBool = (v: unknown): v is boolean => typeof v === 'boolean'
const isStr = (v: unknown): v is string => typeof v === 'string'
const isNonEmpty = isNonEmptyString
const isPos = (v: unknown): boolean => isFiniteNumber(v) && v > 0
const isNonNeg = (v: unknown): boolean => isFiniteNumber(v) && v >= 0
const isPosInt = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v > 0
const isNonNegInt = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0
const isFrac = (v: unknown): boolean => isFiniteNumber(v) && v > 0 && v <= 1
const isHostId = (v: unknown): boolean => typeof v === 'string' && parseExecutionHostId(v)?.id === v
function lit(x: unknown): UiCheck {
  return (v) => v === x
}
function oneOf(...vals: readonly unknown[]): UiCheck {
  const set = new Set(vals)
  return (v) => set.has(v)
}
function opt(c: UiCheck): UiCheck {
  return (v, s, st) => v === undefined || c(v, s, st)
}
function nil(c: UiCheck): UiCheck {
  return (v, s, st) => v === null || c(v, s, st)
}
function or(...cs: UiCheck[]): UiCheck {
  return (v, s, st) => cs.some((c) => c(v, s, st))
}
const withSalvage = (check: UiCheck, salvage: Salvager<unknown>): UiCheck =>
  Object.assign(check, { salvage })
export const isZodParser = (x: unknown): x is { safeParse: (v: unknown) => { success: boolean } } =>
  typeof x === 'object' && x !== null && 'safeParse' in x && typeof x.safeParse === 'function'

function entriesOk(
  v: unknown,
  strict: boolean,
  st0: unknown,
  get: (k: string) => UiCheck | undefined
) {
  const st = G.isActualPlainObject(st0) ? st0 : undefined
  return (
    G.isActualPlainObject(v) &&
    Object.entries(v).every(([k, val]) => {
      const c = G.isReservedPrototypeKey(k) ? null : get(k)
      return (
        c !== null &&
        (c
          ? c(val, strict, own(st, k))
          : strict
            ? G.isOpaqueEcho(val, st, k)
            : G.noReservedDeep(val))
      )
    })
  )
}

function obj(spec: Spec, fallback?: Record<string, unknown>): UiCheck {
  const check: UiCheck = (v, strict, st) =>
    entriesOk(v, strict, st, (k) => own(spec, k)) &&
    G.isActualPlainObject(v) &&
    Object.entries(spec).every(([k, c]) => Object.hasOwn(v, k) || c(undefined, strict))
  if (fallback !== undefined) {
    check.salvage = (v) => {
      if (!G.isActualPlainObject(v)) {
        return null
      }
      const next: Record<string, unknown> = {}
      let repaired = false
      for (const [k, val] of Object.entries(v)) {
        if (G.isReservedPrototypeKey(k)) {
          repaired = true
          continue
        }
        const c = own(spec, k)
        if (!c) {
          if (G.noReservedDeep(val)) {
            next[k] = val
          } else {
            repaired = true
          }
        } else if (c(val, false)) {
          next[k] = val
        } else {
          repaired = true
          const salvaged = c.salvage?.(val)
          if (salvaged) {
            next[k] = salvaged.value
          } else if (Object.hasOwn(fallback, k)) {
            next[k] = fallback[k]
          }
        }
      }
      for (const [k, c] of Object.entries(spec)) {
        if (!Object.hasOwn(next, k) && !c(undefined, false)) {
          if (!Object.hasOwn(fallback, k)) {
            return null
          }
          next[k] = fallback[k]
          repaired = true
        }
      }
      return { value: next, repaired }
    }
  }
  return check
}

function rec(keyCheck: (k: string) => boolean, valCheck: UiCheck, allowOpaque = false): UiCheck {
  const check: UiCheck = (v, strict, st) =>
    entriesOk(v, strict, st, (k) =>
      keyCheck(k) ? valCheck : allowOpaque ? undefined : () => false
    )
  check.salvage = (v) =>
    salvageObjectEntries(v, (k, val) =>
      !keyCheck(k)
        ? allowOpaque && G.noReservedDeep(val)
          ? undefined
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
  const check: UiCheck = (v, strict, st) => {
    const rows = Array.isArray(st) ? st : undefined
    const byKey = strict && opts?.keyFn && rows ? new Map<string, unknown>() : undefined
    if (byKey && opts?.keyFn && rows) {
      for (const r of rows) {
        const k = opts.keyFn(r)
        if (k !== undefined) {
          byKey.set(k, r)
        }
      }
    }
    return G.denseEvery(v, (it, i) => {
      const k = byKey && opts?.keyFn ? opts.keyFn(it) : undefined
      return itemCheck(it, strict, byKey ? (k === undefined ? undefined : byKey.get(k)) : rows?.[i])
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
      if (!Object.hasOwn(v, i) || !itemCheck(v[i], false) || seen?.has(v[i])) {
        repaired = true
        continue
      }
      seen?.add(v[i])
      kept.push(v[i])
    }
    return { value: opts?.emptyAsNull && kept.length === 0 ? null : kept, repaired }
  }
  return check
}

const idKey = (r: unknown): string | undefined =>
  G.isActualPlainObject(r) && typeof r.id === 'string' && r.id.length > 0 ? r.id : undefined
const pairKey =
  (a: string, b: string) =>
  (r: unknown): string | undefined =>
    G.isActualPlainObject(r) && typeof r[a] === 'string' && typeof r[b] === 'string'
      ? `${r[a]}\0${r[b]}`
      : undefined

const boundsCheck = obj({ x: isFiniteNumber, y: isFiniteNumber, width: isPos, height: isPos })
const anchorCheck = obj({ x: isFiniteNumber, y: isFiniteNumber })
const strArr = arr(isStr)
const hostIdArr = arr(isHostId)
const nullableHostIdArr: UiCheck = Object.assign(nil(hostIdArr), {
  salvage: (v: unknown) =>
    v === null ? { value: null, repaired: false } : arr(isHostId, { emptyAsNull: true }).salvage!(v)
})
const CARD_PROP_SET: ReadonlySet<string> = new Set(WORKTREE_CARD_PROPERTIES)
const hookEntry = obj({
  contentHash: isNonEmpty,
  approvedAt: isNonNeg,
  previousContentHashes: opt(arr(isNonEmpty))
})
const hookRepo = obj(
  {
    all: opt(obj({ approvedAt: isNonNeg })),
    ...mapAny('setup initialize refresh commands archive issueCommand vmRecipe', opt(hookEntry))
  },
  {}
)
const hookRepoSalvage = withSalvage(
  (v, s, st) => hookRepo(v, s, st),
  (v) => {
    const res = hookRepo.salvage?.(v)
    return res && G.isActualPlainObject(res.value) && Object.keys(res.value).length > 0 ? res : null
  }
)
const petSpriteShape = {
  ...mapAny('frameWidth frameHeight columns rows sheetWidth sheetHeight', isPosInt),
  fps: isPos,
  defaultAnimation: opt(isStr),
  animations: opt(
    rec(isNonEmpty, obj({ row: isNonNegInt, frames: isPosInt, frameDurationsMs: opt(arr(isPos)) }))
  )
}
const customPetSpec = {
  ...mapAny('id fileName mimeType', isNonEmpty),
  label: isStr,
  kind: opt(oneOf('image', 'bundle')),
  sprite: opt(obj(petSpriteShape)),
  spriteFps: opt(isPos)
}
const customPetsCheck: UiCheck = Object.assign(arr(obj(customPetSpec), { keyFn: idKey }), {
  carry: (v: unknown, st: unknown) =>
    G.carryRowsById(v, st, customPetSpec, { sprite: petSpriteShape })
})
const pendingRemovalItem: UiCheck = (v, strict, st) => {
  const sp = G.noReservedDeep(v) ? G.splitKnownKeys(v, PendingRuntimeRepoRemovalSchema.shape) : null
  return Boolean(
    sp &&
    PendingRuntimeRepoRemovalSchema.safeParse(sp.known).success &&
    isNonNeg(sp.known.requestedAt) &&
    (!strict || G.splitMatchesStored(sp, G.isActualPlainObject(st) ? st : undefined))
  )
}
const groupByCheck = withSalvage(oneOf('none', 'workspace-status', 'repo', 'pr-status'), (v) =>
  v === 'flat'
    ? { value: 'none', repaired: true }
    : v === 'parent'
      ? { value: 'repo', repaired: true }
      : null
)
const gitGraphEntryCheck: UiCheck = (v) =>
  v === 'head' ||
  v === 'all' ||
  (Array.isArray(v) &&
    v.length <= 1000 &&
    G.denseEvery(v, (r) => GitHistoryRefName.safeParse(r).success))
const paneStampRecord = rec(isNonEmpty, isNonNeg)
const plainSalvage =
  (fn: (v: unknown) => unknown): Salvager<unknown> =>
  (v) =>
    G.isActualPlainObject(v) ? { value: fn(v), repaired: true } : null
function mainOwnedShapeCheck(k: keyof typeof MainOwnedUiUpdatesSchema.shape): UiCheck {
  return (v) => {
    const parser = Reflect.get(MainOwnedUiUpdatesSchema.shape, k)
    return G.noReservedDeep(v) && isZodParser(parser) && parser.safeParse(v).success
  }
}

export const SHARED_UI_OVERRIDES: Partial<Record<keyof PersistedUIState, UiCheck>> = {
  ...mapKeys(
    'sidebarWidth rightSidebarWidth markdownTocPanelWidth combinedDiffFileTreeWidth workspaceBoardColumnWidth nativeChatFontSize browserExtensionSidePanelWidth petSize sidekickSize',
    isPos
  ),
  ...mapKeys('sidebarBotsHeight sidebarThreadsHeight', nil(isPos)),
  ...mapKeys('visibleWorkspaceHostIds agentsVisibleHostIds botsVisibleHostIds', nullableHostIdArr),
  ...mapKeys(
    'acknowledgedAgentsByPaneKey activityClearedAtByPaneKey manuallyUnreadTurnsByPaneKey',
    paneStampRecord
  ),
  ...mapKeys('showDotfilesByWorktree notificationsMutedByWorktree', rec(isNonEmpty, isBool)),
  ...mapKeys('customPets customSidekicks', customPetsCheck),
  ...mapKeys(
    'activityBarOrder activityBarBotOrder activityBarHidden agentsFilterRepoIds botGroupItemsEverywhere activityMarkSeeds agentsCollapsedGroups filterRepoIds collapsedGroups setupScriptPromptDismissedRepoIds contextualToursSeenIds',
    strArr
  ),
  activeView: isTopLevelView,
  workspaceBoardOpacity: (v) => isFiniteNumber(v) && v >= 0 && v <= 1,
  sidebarThreadsPosition: oneOf(0, 1, 2),
  lastUpdateCheckAt: nil(isNonNeg),
  windowBounds: nil(boundsCheck),
  browserDevToolsDock: obj({
    side: oneOf('bottom', 'right'),
    bottomFraction: isFrac,
    rightFraction: isFrac
  }),
  groupBy: groupByCheck,
  workspaceHostScope: (v) => v === 'all' || isHostId(v),
  workspaceHostOrder: hostIdArr,
  automationHostFilter: or(
    obj({ kind: lit('all') }),
    obj({ kind: lit('host'), hostKey: isNonEmpty })
  ),
  manualRepoOrder: arr(obj({ hostId: isHostId, repoId: isNonEmpty }), {
    keyFn: pairKey('hostId', 'repoId')
  }),
  statusBarItems: arr((v) => isStr(v) && KNOWN_STATUS_BAR_ITEM_SET.has(v), { dedupe: true }),
  worktreeCardProperties: arr((v) => isStr(v) && CARD_PROP_SET.has(v), { dedupe: true }),
  workspaceStatuses: arr(
    obj({ id: isNonEmpty, label: isStr, color: opt(isStr), icon: opt(isStr) }),
    {
      keyFn: idKey
    }
  ),
  botSidebarView: obj(
    {
      sortBy: oneOf('manual', 'smart', 'recent', 'name'),
      ...mapAny('hidePausedBots hideSleepingWorkers', isBool),
      ...mapAny('hideSleepingBots hideSharedBots hidePoppedOutBots', opt(isBool)),
      workerDisplay: opt(obj(mapAny('projectBadge projectName agentIcon timestamp status', isBool)))
    },
    DEFAULT_BOT_SIDEBAR_VIEW
  ),
  botChatFolds: rec(isNonEmpty, oneOf('open', 'folded')),
  botItemActivityMarks: rec(isNonEmpty, obj(mapAny('seen cleared unread', opt(isNonNeg)))),
  statusBarUsageFormat: obj(
    {
      template: isStr,
      byProvider: opt(rec((k) => STATUS_BAR_USAGE_PROVIDERS.has(k), opt(isStr), true))
    },
    DEFAULT_STATUS_BAR_USAGE_FORMAT
  ),
  explorerDisplayRootByWorktree: rec(isNonEmpty, isStr),
  gitGraphFiltersByWorktree: rec(isNonEmpty, gitGraphEntryCheck),
  trustedOrcaHooks: rec(isNonEmpty, hookRepoSalvage),
  taskResumeState: obj(
    {
      githubMode: opt(oneOf('items', 'project')),
      githubItemsPreset: opt(nil(isStr)),
      ...mapAny('githubItemsQuery linearQuery jiraQuery', opt(isStr)),
      githubProjectHiddenFieldIdsByView: opt(rec(() => true, strArr)),
      linearMode: opt(oneOf('issues', 'projects', 'views', 'in-orca')),
      linearPreset: opt(oneOf('assigned', 'created', 'all', 'completed')),
      linearContext: opt(
        obj({
          kind: oneOf('project', 'view'),
          ...mapAny('id workspaceId', isStr),
          model: opt(oneOf('issue', 'project'))
        })
      ),
      jiraPreset: opt(oneOf('assigned', 'reported', 'all', 'done'))
    },
    {}
  ),
  workspaceCleanup: obj(
    {
      dismissals: rec(
        isNonEmpty,
        obj({
          ...mapAny('worktreeId fingerprint', isStr),
          dismissedAt: isNonNeg,
          classifierVersion: isPosInt,
          executionHostId: opt(isHostId)
        })
      )
    },
    { dismissals: {} }
  ),
  featureTipsSeenIds: arr(isFeatureTipSeenId, { dedupe: true }),
  featureInteractions: rec(
    isFeatureInteractionId,
    obj({ firstInteractedAt: isNonNeg, interactionCount: opt(isPosInt) }),
    true
  )
}

export const DESKTOP_ONLY_WRITABLE_UI_CHECKS = {
  pendingRuntimeRepoRemovals: arr(pendingRemovalItem, {
    keyFn: pairKey('environmentId', 'repoId')
  }),
  wslMovedSectionCollapsed: isBool,
  hiddenWslMovedProjectKeys: strArr,
  usageMachine: (v: unknown) => v === null || (isStr(v) && normalizeUsageMachine(v) === v)
} as const satisfies Partial<Record<keyof PersistedUIState, UiCheck>>

const folderIconCheck = or(
  obj({ type: lit('lucide'), name: isNonEmpty }),
  obj({ type: lit('emoji'), emoji: isNonEmpty }),
  obj({ type: lit('letters'), text: isNonEmpty })
)
export const MAIN_ONLY_READ_ONLY_UI_CHECKS = {
  ...mapKeys(
    '_explorerDisplayRootMigrated _expandedWorktreeCardPropertiesDefaulted _jiraIssueWorktreeCardPropertyDefaulted _hostWorktreeCardPropertyDefaulted starNagCompleted onboardingSettled',
    isBool
  ),
  ...mapKeys(
    'starNagNextThreshold starNagCleanAgentRuns launchesSinceOnboardingClosed threadRecordsFloor',
    isNonNeg
  ),
  ...mapKeys('starNagBaselineAgents starNagDeferredUntil', nil(isNonNeg)),
  ...mapKeys('starNagAppVersion starNagAgentValueMomentAppVersion', nil(isStr)),
  trayMinimizeNoticeShown: mainOwnedShapeCheck('trayMinimizeNoticeShown'),
  windowFullScreen: mainOwnedShapeCheck('windowFullScreen'),
  dashboardPopoutBounds: nil(boundsCheck),
  petWindowAnchor: nil(anchorCheck),
  onboardingLastLaunchId: isStr,
  mobileAnnouncementsSeen: strArr,
  botSidebarFolders: withSalvage(
    obj({
      folders: arr(
        obj({
          ...mapAny('id name', isNonEmpty),
          folded: isBool,
          keys: strArr,
          icon: opt(folderIconCheck),
          color: opt(isStr)
        })
      )
    }),
    plainSalvage(normalizeBotFolderMirror)
  ),
  jiraSavedFilterState: withSalvage(
    obj({ filters: arr(obj(mapAny('id name jql', isNonEmpty))), activeFilterId: nil(isStr) }),
    plainSalvage(normalizeJiraSavedFilterState)
  ),
  jiraQuickFilterState: withSalvage(
    obj({ statuses: strArr }),
    plainSalvage(normalizeJiraQuickFilterState)
  ),
  teammateActivityMarks: rec(
    isNonEmpty,
    obj(
      mapAny(
        'acknowledgedAgentsByPaneKey activityClearedAtByPaneKey manuallyUnreadTurnsByPaneKey',
        opt(paneStampRecord)
      ),
      {}
    )
  ),
  threadNotificationSnoozes: rec(
    isNonEmpty,
    or(
      isNonNeg,
      obj({
        ...mapAny('until revision', isNonNeg),
        ...mapAny('setAt returnedAt sentAt promptAt faultAt', opt(isNonNeg)),
        ...mapAny('standing requests', opt(strArr)),
        ...mapAny('seen undone cleared', opt(lit(true))),
        ...mapAny('promptId promptInteractionId agent provider', opt(isStr)),
        workerPrompts: opt(arr(obj({ ...mapAny('pane dispatch', isStr), prompts: opt(strArr) })))
      })
    )
  ),
  threadRecords: withSalvage(
    rec(
      isNonEmpty,
      obj({
        ...mapAny('workspace agent pane', isNonEmpty),
        ...mapAny('chat provider', opt(isStr)),
        reopenedAt: opt(isNonNeg),
        choice: opt(
          obj({
            state: oneOf('open', 'done', 'deleted'),
            at: isNonNeg,
            ...mapAny('turn doneAt returnedAt', opt(isNonNeg))
          })
        ),
        last: opt(obj({ title: isStr, at: isNonNeg, turn: opt(isNonNeg), midTurn: opt(lit(true)) }))
      })
    ),
    plainSalvage((v) =>
      Object.fromEntries(
        Object.entries(parseThreadRecords(v)).filter(
          ([k, entry]) => !G.isReservedPrototypeKey(k) && G.noReservedDeep(entry)
        )
      )
    )
  )
} as const satisfies Partial<Record<keyof PersistedUIState, UiCheck>>
