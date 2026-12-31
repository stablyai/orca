import { expect, it, vi } from 'vitest'
import type {
  AutomationCreateInput,
  AutomationUpdateInput
} from '#shared/automations/automation-definition'
import type {
  AutomationDestination,
  AutomationUpdatePreconditions
} from '#shared/automations/ownership/automation-owner-precondition'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { RUNTIME_CAPABILITIES } from '#shared/remote-runtime/protocol/protocol-version'
import type { ProjectHostSetup } from '#shared/project/project-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  createAutomation,
  deleteAutomation,
  listAutomations,
  updateAutomation,
  type AutomationDefinitionOperations
} from '../../../src/main/persistence/scheduling-automations/automation-definition-operations'
import { buildAutomationHostCatalog } from '@/components/automations/hosts/automation-host-catalog'
import { resolveAutomationCreateDestination } from '@/components/automations/authoring/automation-create-destination'
import type { AutomationDraft } from '@/components/automations/authoring/AutomationEditorDialog'
import { parseDraftTime } from '@/components/automations/authoring/automation-draft-model'
import { buildAutomationEditDraft } from '@/components/automations/authoring/automation-edit-draft'
import { saveOrcaAutomation } from '@/components/automations/authoring/automation-orca-save'
import type { AutomationSaveContext } from '@/components/automations/authoring/automation-save-context'
import {
  moveAutomationToDestination,
  type AutomationMoveOperationContext
} from '@/components/automations/authoring/automation-orca-save-operations'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  getRuntimeEnvironmentStatus: async () => ({ capabilities: RUNTIME_CAPABILITIES })
}))

function store(
  storageAuthority: AutomationDefinitionOperations['storageAuthority']
): AutomationDefinitionOperations {
  return {
    state: {
      ...getDefaultPersistedState('/home/demo'),
      repos: [
        {
          id: 'reporting',
          path: '/home/demo/reporting',
          displayName: 'Reporting',
          upstream: { owner: 'demo', repo: 'reporting' },
          badgeColor: '#888888',
          addedAt: 1
        }
      ],
      projectHostSetups: [
        {
          id: 'reporting-setup',
          projectId: 'reporting-project',
          hostId: 'local',
          repoId: 'reporting',
          path: '/home/demo/reporting',
          displayName: 'Reporting',
          setupState: 'ready',
          setupMethod: 'imported-existing-folder',
          createdAt: 1,
          updatedAt: 1
        }
      ]
    },
    storageAuthority,
    flush: () => {},
    recordCreated: () => {}
  }
}

const firstInput: AutomationCreateInput = {
  name: 'Nightly report',
  prompt: 'Summarize open issues.',
  projectId: 'reporting',
  agentId: 'claude',
  workspaceMode: 'new_per_run',
  timezone: 'UTC',
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  dtstart: Date.UTC(2026, 11, 1, 9)
}

function moveHarness() {
  rpc.mockClear()
  const sourceStore = store('runtime')
  const destinationStore = store('desktop')
  const source = createAutomation(sourceStore, firstInput)
  const catalog = buildAutomationHostCatalog({
    desktop: {
      label: 'Laptop',
      ssh: {
        targetsHydrated: true,
        targets: [],
        removedTargetLabels: new Map(),
        connectionStatusByTargetId: new Map()
      }
    },
    runtimes: [],
    runtimeCatalogSettled: true
  })
  const destination = resolveAutomationCreateDestination(
    catalog.entries.find((entry) => entry.kind === 'self')
  )
  if (destination.status !== 'ready') {
    throw new Error('Expected a ready destination')
  }
  const context: AutomationMoveOperationContext = {
    automationDialogTarget: { kind: 'environment', environmentId: 'source' },
    automationDispatchContext: { capturedOwners: new Map(), authority: { kind: 'desktop' } },
    editingRowKey: null,
    draftAtOpen: null,
    moveAttemptsRef: { current: new Map() },
    invalidateWrittenHost: () => {}
  }
  const faults = {
    rejectCreate: false,
    rejectDelete: true,
    loseCreateReply: false,
    loseUpdateReply: false
  }
  type Request =
    | [
        RuntimeClientTarget,
        'automation.create',
        Omit<AutomationCreateInput, 'projectId'> & {
          repo: string
          workspace?: string
          destination: AutomationDestination
        }
      ]
    | [
        RuntimeClientTarget,
        'automation.update',
        AutomationUpdatePreconditions & {
          id: string
          updates: AutomationUpdateInput & { repo?: string; workspace?: string }
        }
      ]
    | [RuntimeClientTarget, 'automation.delete', { id: string }]
    | [RuntimeClientTarget, 'automation.list']
  rpc.mockImplementation(async (...[target, method, request]: Request) => {
    const host =
      target.kind === 'environment' && target.environmentId === 'source'
        ? sourceStore
        : destinationStore
    if (method === 'automation.create') {
      if (faults.rejectCreate) {
        throw new Error('Destination unreachable')
      }
      const { destination: landing, repo, workspace, ...fields } = request
      const input = { ...fields, projectId: repo.slice(3), workspaceId: workspace?.slice(3) }
      const automation = createAutomation(host, input, { destination: landing })
      if (faults.loseCreateReply) {
        throw new Error('Destination create reply lost')
      }
      return { automation }
    }
    if (method === 'automation.update') {
      const { repo, workspace, ...fields } = request.updates
      const updates = {
        ...fields,
        projectId: repo?.slice(3),
        ...(workspace ? { workspaceId: workspace.slice(3) } : {})
      }
      const automation = updateAutomation(host, request.id, updates, request)
      if (faults.loseUpdateReply) {
        throw new Error('Destination update reply lost')
      }
      return { automation }
    }
    if (method === 'automation.delete') {
      if (faults.rejectDelete) {
        throw new Error('Source refused deletion')
      }
      deleteAutomation(host, request.id)
      return {}
    }
    return { automations: listAutomations(host.state) }
  })

  // A client lists a paired server's rows under the server's id; the server stores its own.
  const listedByClient = (setups: ProjectHostSetup[] = []): ProjectHostSetup[] =>
    setups.map((setup) => ({ ...setup, hostId: 'runtime:destination' }))

  // Each call is one form session: it opens on the source, applies the edit and saves until it closes.
  const saveSession = async (...tries: ((draft: AutomationDraft) => AutomationDraft)[]) => {
    const [latest] = listAutomations(sourceStore.state)
    const draftAtOpen = buildAutomationEditDraft(latest)
    const notices: unknown[] = []
    for (const edit of tries) {
      const draft = edit(draftAtOpen)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The save reads only these parts of the page.
      const page = {
        store: { projectHostSetups: listedByClient(destinationStore.state.projectHostSetups) },
        local: {
          draft,
          draftAtOpen,
          editingAutomationId: latest.id,
          editingRowKey: null,
          targetEdited: true,
          moveAttemptsRef: context.moveAttemptsRef,
          setEditorNotice: (notice: unknown) => notices.push(notice),
          setEditorNoticeHost: () => {},
          setAutomations: () => {},
          selectAutomationId: () => {},
          setCreateOpen: () => {}
        },
        list: { capturedAutomationOwners: new Map() },
        setup: { loadAutomationYamlHooksForRepo: async () => null },
        destination: {
          automationHostTarget: context.automationDialogTarget,
          automationDispatchContext: context.automationDispatchContext,
          invalidateWrittenHost: () => {},
          invalidateRowHost: () => {},
          rowRecoveryHost: () => null
        },
        destinationForm: {
          dialogRepos: destinationStore.state.repos.map((repo) => ({
            ...repo,
            executionHostId: 'runtime:destination'
          })),
          editHostEntries: catalog.entries,
          editHostResolution: destination,
          automationDialogTarget: context.automationDialogTarget,
          editingDestination: { projectId: draft.projectId, destination }
        },
        pageRefresh: { refresh: async () => {} }
      } as unknown as AutomationSaveContext
      await saveOrcaAutomation(page, {
        ...parseDraftTime(draft.time),
        now: Date.UTC(2026, 11, 2),
        surface: 'terminal'
      })
    }
    return notices
  }

  return {
    faults,
    saveSession,
    updateSource: (updates: AutomationUpdateInput) =>
      updateAutomation(sourceStore, source.id, updates),
    updateCopy: (updates: AutomationUpdateInput) =>
      updateAutomation(destinationStore, listAutomations(destinationStore.state)[0].id, updates),
    deleteCopy: () =>
      deleteAutomation(destinationStore, listAutomations(destinationStore.state)[0].id),
    source,
    context,
    destination,
    move: (input: AutomationCreateInput) =>
      moveAutomationToDestination(context, source, destination, input),
    sourceRows: () => listAutomations(sourceStore.state),
    destinationRows: () => listAutomations(destinationStore.state)
  }
}

it('keeps revised edits when a cross-host move is retried after a failed deletion', async () => {
  const harness = moveHarness()
  const { faults, source, move, sourceRows, destinationRows } = harness
  expect(await move(firstInput)).toMatchObject({ saved: { ok: true }, originalRemoved: false })
  const copyId = destinationRows()[0]?.id
  faults.rejectDelete = false
  faults.loseUpdateReply = true
  const revised = { ...firstInput, prompt: 'Summarize open issues and pull requests.' }
  expect(await move(revised)).toMatchObject({ saved: { ok: false }, originalRemoved: false })
  expect(sourceRows()).toMatchObject([{ id: source.id }])
  expect(destinationRows()).toMatchObject([{ id: copyId, prompt: revised.prompt }])

  faults.loseUpdateReply = false
  expect(await move(revised)).toMatchObject({ saved: { ok: true }, originalRemoved: true })
  expectMoved(harness, { id: copyId, prompt: 'Summarize open issues and pull requests.' })
})

it('restores the branch and setup choice the first copy dropped for an existing workspace', async () => {
  const harness = moveHarness()
  const { faults, move, destinationRows } = harness
  const input: AutomationCreateInput = {
    ...firstInput,
    baseBranch: 'main',
    setupDecision: 'run',
    setupTrustHash: 'approved'
  }
  await move({ ...input, workspaceMode: 'existing', workspaceId: 'reporting::/home/demo/w' })
  expect(destinationRows()).toMatchObject([{ workspaceMode: 'existing', baseBranch: null }])
  faults.rejectDelete = false
  expect(await move(input)).toMatchObject({ saved: { ok: true }, originalRemoved: true })
  expectMoved(harness, {
    workspaceMode: 'new_per_run',
    workspaceId: null,
    baseBranch: 'main',
    setupDecision: 'run',
    setupTrustHash: 'approved'
  })
})

it('never leaves the destination on wider permissions than the retry chose', async () => {
  const { faults, move, sourceRows, destinationRows } = moveHarness()
  await move({
    ...firstInput,
    launchSetupPatch: fullAccess.launchSetupPatch
  })
  expect(destinationRows()[0]?.launchSetup).toEqual({
    surface: 'terminal',
    launchPreferences: { permissionMode: 'full-access' }
  })
  faults.rejectDelete = false
  const retried = await move({
    ...firstInput,
    launchSetupPatch: { surface: 'terminal', arguments: { kind: 'legacy-extras', value: '' } }
  })
  expect(retried).toMatchObject({ saved: { ok: true }, originalRemoved: true })
  expect(sourceRows()).toEqual([])
  expect(destinationRows()[0]?.launchSetup).toEqual({ surface: 'terminal' })
})

it('replaces a revision whose create reply was lost when the edit is undone', async () => {
  const { faults, move, destinationRows } = moveHarness()
  rpc.mockRejectedValueOnce(new Error('Destination unreachable'))
  await move(firstInput)
  expect(destinationRows()).toEqual([])
  faults.loseCreateReply = true
  await move({ ...firstInput, prompt: 'Delete stale branches.' })
  expect(destinationRows()).toMatchObject([{ prompt: 'Delete stale branches.' }])
  faults.loseCreateReply = false
  faults.rejectDelete = false
  expect(await move(firstInput)).toMatchObject({ saved: { ok: true }, originalRemoved: true })
  expect(destinationRows()).toMatchObject([{ prompt: 'Summarize open issues.' }])
})

it('finds the first copy again after both hosts change their pairing revision', async () => {
  const harness = moveHarness()
  const { faults, source, context, destination, destinationRows } = harness
  const moveAtRevision = (pairingRevision: number, input: AutomationCreateInput) => {
    const authority = { kind: 'runtime', environmentId: 'source', pairingRevision } as const
    const selector = { kind: 'self' } as const
    return moveAutomationToDestination(
      {
        ...context,
        editingRowKey: 'row',
        automationDispatchContext: {
          authority,
          capturedOwners: new Map([
            ['row', { owner: { authority, selector }, authority, selector }]
          ])
        }
      },
      source,
      {
        ...destination,
        authority: { kind: 'runtime', environmentId: 'destination', pairingRevision }
      },
      input
    )
  }
  expect(await moveAtRevision(1, firstInput)).toMatchObject({
    saved: { ok: true },
    originalRemoved: false
  })
  const copyId = destinationRows()[0]?.id
  faults.rejectDelete = false
  expect(
    await moveAtRevision(2, { ...firstInput, prompt: 'Summarize merged pull requests.' })
  ).toMatchObject({ saved: { ok: true }, originalRemoved: true })
  expectMoved(harness, { id: copyId, prompt: 'Summarize merged pull requests.' })
})

const unedited = (draft: AutomationDraft) => draft
const editPromptAndPermissions = (draft: AutomationDraft): AutomationDraft => ({
  ...draft,
  prompt: 'Summarize merged pull requests.',
  launchSetupPatch: { choices: { permissionMode: 'ask' } }
})
const fullAccess: AutomationUpdateInput = {
  launchSetupPatch: {
    copy: { surface: 'terminal', launchPreferences: { permissionMode: 'full-access' } }
  }
}

async function sessionHarness() {
  const harness = moveHarness()
  harness.updateSource(fullAccess)
  expect(await harness.saveSession(editPromptAndPermissions)).toEqual([])
  expect(harness.sourceRows()).toHaveLength(1)
  expect(harness.destinationRows()).toMatchObject([{ prompt: 'Summarize merged pull requests.' }])
  expect(harness.destinationRows()[0]?.launchSetup?.launchPreferences?.permissionMode).toBe('ask')
  return harness
}

type MoveHarness = ReturnType<typeof moveHarness>

function expectMoved({ sourceRows, destinationRows }: MoveHarness, copy: object) {
  expect(sourceRows()).toEqual([])
  expect(destinationRows()).toMatchObject([copy])
}

const askOnly = { launchSetup: { launchPreferences: { permissionMode: 'ask' } } }

function expectMovedWithEdits(harness: MoveHarness) {
  expectMoved(harness, { prompt: 'Summarize merged pull requests.', ...askOnly })
}

function endFaults({ faults }: MoveHarness) {
  faults.rejectDelete = faults.loseCreateReply = faults.loseUpdateReply = false
}

it('keeps the first try’s prompt and narrower permissions when a later form edits nothing', async () => {
  const harness = await sessionHarness()
  harness.faults.rejectDelete = false
  expect(await harness.saveSession(unedited)).toEqual([])
  expectMovedWithEdits(harness)
  expect(rpc.mock.calls.filter(([, method]) => method === 'automation.update')).toEqual([])
})

it('applies only a later form’s own edits to the copy', async () => {
  const harness = await sessionHarness()
  harness.faults.rejectDelete = false
  await harness.saveSession((draft) => ({ ...draft, preset: 'daily', time: '17:30' }))
  expectMovedWithEdits(harness)
  expect(harness.destinationRows()[0]?.rrule).toBe('FREQ=DAILY;BYHOUR=17;BYMINUTE=30')
})

it('edits launch arguments without restoring the source’s wider permissions', async () => {
  const harness = await sessionHarness()
  harness.faults.rejectDelete = false
  await harness.saveSession((draft) => ({
    ...draft,
    launchSetupPatch: { arguments: { kind: 'value', value: '--verbose' } }
  }))
  expectMovedWithEdits(harness)
  expect(harness.destinationRows()[0]?.launchSetup?.agentArgs).toBe('--verbose')
})

it.each([
  ['the confirmed copy', {}, 'Summarize merged pull requests.'],
  ['an edit made on the copy', { prompt: 'EDITED ON COPY' }, 'EDITED ON COPY']
])('returns to %s after a later form’s update reply was lost', async (_to, onCopy, prompt) => {
  const harness = await sessionHarness()
  harness.updateCopy(onCopy)
  harness.faults.rejectDelete = false
  harness.faults.loseUpdateReply = true
  await harness.saveSession((draft) => ({ ...draft, prompt: 'Delete stale branches.' }))
  expect(harness.destinationRows()).toMatchObject([{ prompt: 'Delete stale branches.' }])
  expect(harness.sourceRows()).toHaveLength(1)
  harness.faults.loseUpdateReply = false
  await harness.saveSession(unedited)
  expectMoved(harness, { prompt, ...askOnly })
})

it('undoes a later form’s lost edit back to the confirmed copy', async () => {
  const harness = await sessionHarness()
  harness.faults.rejectDelete = false
  harness.faults.loseUpdateReply = true
  await harness.saveSession(
    (draft) => ({ ...draft, prompt: 'Delete stale branches.' }),
    (draft) => {
      harness.faults.loseUpdateReply = false
      return draft
    }
  )
  expectMovedWithEdits(harness)
})

function rejectNextCreate() {
  const respond = rpc.getMockImplementation()
  let rejected = false
  rpc.mockImplementation(async (...request) => {
    if (request[1] === 'automation.create' && !rejected) {
      rejected = true
      throw new Error('Destination unreachable')
    }
    return respond?.(...request)
  })
}

it('keeps edits made on the copy, even one equal to what a later form’s failed create sent', async () => {
  const harness = await sessionHarness()
  harness.updateCopy({ ...fullAccess, prompt: 'EDITED ON COPY', enabled: false })
  harness.faults.rejectDelete = false
  rejectNextCreate()
  const revise = (draft: AutomationDraft) => ({ ...draft, prompt: 'Delete stale branches.' })
  expect(await harness.saveSession(revise)).not.toEqual([])
  expect(harness.sourceRows()).toHaveLength(1)
  harness.updateCopy({ baseBranch: 'release', prompt: 'Delete stale branches.' })
  await harness.saveSession(unedited)
  expectMoved(harness, {
    prompt: 'Delete stale branches.',
    enabled: false,
    baseBranch: 'release',
    launchSetup: { launchPreferences: { permissionMode: 'full-access' } }
  })
})

it('keeps the copy running when only the original was paused before the retry', async () => {
  const harness = await sessionHarness()
  harness.updateSource({ enabled: false })
  harness.faults.rejectDelete = false
  await harness.saveSession(unedited)
  expectMovedWithEdits(harness)
  expect(harness.destinationRows()[0]?.enabled).toBe(true)
})

it('reapplies a repeated edit over what the copy was changed to', async () => {
  const harness = await sessionHarness()
  harness.updateCopy({ ...fullAccess, prompt: 'EDITED ON COPY' })
  harness.faults.rejectDelete = false
  await harness.saveSession(editPromptAndPermissions)
  expectMovedWithEdits(harness)
})

it('takes what changed on either host between two forms', async () => {
  const harness = await sessionHarness()
  harness.updateSource({
    name: 'Weekly report',
    launchSetupPatch: { choices: { model: 'opus' } }
  })
  harness.updateCopy({ missedRunGraceMinutes: 30 })
  harness.faults.rejectDelete = false
  await harness.saveSession(unedited)
  expectMovedWithEdits(harness)
  expect(harness.destinationRows()).toMatchObject([
    {
      name: 'Weekly report',
      missedRunGraceMinutes: 30,
      launchSetup: { launchPreferences: { model: 'opus' } }
    }
  ])
})

it('keeps the first try’s workspace when a later form only fills in its hidden default', async () => {
  const harness = moveHarness()
  const workspaceId = 'reporting::/home/demo/w'
  await harness.saveSession((draft) => ({
    ...draft,
    workspaceMode: 'existing',
    workspaceId,
    reuseSession: true
  }))
  harness.faults.rejectDelete = false
  await harness.saveSession((draft) => ({
    ...draft,
    workspaceId: 'reporting::/home/demo/reporting'
  }))
  expectMoved(harness, { workspaceMode: 'existing', workspaceId, reuseSession: true })
})

it.each([
  ['nothing', {}, 'Summarize merged pull requests.'],
  ['the prompt', { prompt: 'EDITED ON COPY' }, 'EDITED ON COPY']
])(
  'keeps the copy a lost create reply left when a later form edits nothing and the copy changed %s',
  async (_changed, onCopy, prompt) => {
    const harness = moveHarness()
    harness.updateSource(fullAccess)
    harness.faults.loseCreateReply = true
    await harness.saveSession(editPromptAndPermissions)
    expect(harness.sourceRows()).toHaveLength(1)
    harness.updateCopy(onCopy)
    harness.updateSource({ enabled: false, name: 'Weekly report' })
    endFaults(harness)
    await harness.saveSession(unedited)
    expectMoved(harness, {
      prompt,
      name: 'Weekly report',
      enabled: true,
      launchSetup: { launchPreferences: { permissionMode: 'ask' } }
    })
  }
)

it('keeps a later form’s narrower permissions when the first create never landed', async () => {
  const harness = moveHarness()
  harness.faults.rejectCreate = true
  await harness.saveSession(unedited)
  expect(harness.destinationRows()).toEqual([])
  harness.updateSource({ ...fullAccess, prompt: 'Changed on the source.' })
  harness.faults.rejectCreate = false
  harness.faults.loseCreateReply = true
  await harness.saveSession(editPromptAndPermissions)
  expect(harness.sourceRows()).toHaveLength(1)
  endFaults(harness)
  await harness.saveSession(unedited)
  expectMovedWithEdits(harness)
})

it('saves what a later form shows when the copy was deleted to undo the move', async () => {
  const harness = moveHarness()
  harness.updateSource({ launchSetupPatch: { choices: { permissionMode: 'ask' } } })
  await harness.saveSession((draft) => ({
    ...draft,
    prompt: 'Delete stale branches.',
    launchSetupPatch: { choices: { permissionMode: 'full-access' } }
  }))
  harness.deleteCopy()
  harness.faults.rejectDelete = false
  await harness.saveSession(unedited)
  expectMoved(harness, { prompt: 'Summarize open issues.', ...askOnly })
})

it('saves what a form shows when the copy was deleted between two tries', async () => {
  const harness = await sessionHarness()
  await harness.saveSession(unedited, (draft) => {
    harness.deleteCopy()
    harness.faults.rejectDelete = false
    return draft
  })
  expectMoved(harness, {
    prompt: 'Summarize open issues.',
    launchSetup: { launchPreferences: { permissionMode: 'full-access' } }
  })
})

it('keeps a second try’s narrower permissions when only its create landed', async () => {
  const harness = moveHarness()
  harness.faults.rejectCreate = true
  await harness.saveSession(editPromptAndPermissions, (draft) => {
    harness.updateSource({ ...fullAccess, prompt: 'Changed on the source.' })
    harness.faults.rejectCreate = false
    harness.faults.loseCreateReply = true
    return editPromptAndPermissions(draft)
  })
  expect(harness.sourceRows()).toHaveLength(1)
  endFaults(harness)
  await harness.saveSession(unedited)
  expectMovedWithEdits(harness)
})

it('never applies a later form’s launch arguments to another agent', async () => {
  const harness = moveHarness()
  await harness.saveSession((draft) => ({
    ...draft,
    agentId: 'codex',
    prompt: 'Summarize merged pull requests.',
    launchSetupPatch: { copy: { surface: 'terminal' } }
  }))
  expect(harness.destinationRows()).toMatchObject([{ agentId: 'codex' }])
  harness.faults.rejectDelete = false
  await harness.saveSession((draft) => ({
    ...draft,
    launchSetupPatch: { arguments: { kind: 'value', value: '--dangerously-skip-permissions' } }
  }))
  expectMoved(harness, {
    agentId: 'claude',
    prompt: 'Summarize merged pull requests.',
    launchSetup: { agentArgs: '--dangerously-skip-permissions' }
  })
})

const setArguments = (value: string): AutomationUpdateInput => ({
  launchSetupPatch: { arguments: { kind: 'value', value } }
})

it.each([
  '--dangerously-skip-permissions --verbose',
  '--permission-mode bypassPermissions --verbose'
])('keeps narrower permissions when the source’s arguments become %s', async (later) => {
  const harness = moveHarness()
  harness.updateSource(setArguments('--dangerously-skip-permissions'))
  await harness.saveSession(editPromptAndPermissions)
  harness.updateSource(setArguments(later))
  harness.faults.rejectDelete = false
  await harness.saveSession(unedited)
  expectMovedWithEdits(harness)
  expect(harness.destinationRows()[0]?.launchSetup?.agentArgs).toBeNull()
})

it('keeps another agent’s narrower permissions when the source’s arguments change', async () => {
  const harness = moveHarness()
  harness.updateSource(fullAccess)
  await harness.saveSession((draft) => ({
    ...draft,
    agentId: 'codex',
    prompt: 'Summarize merged pull requests.',
    launchSetupPatch: {
      copy: { surface: 'terminal', launchPreferences: { permissionMode: 'ask' } }
    }
  }))
  harness.updateSource(setArguments('--verbose'))
  harness.faults.rejectDelete = false
  await harness.saveSession(unedited)
  expectMovedWithEdits(harness)
  expect(harness.destinationRows()[0]?.agentId).toBe('codex')
})

it('takes narrower permissions set on the source when the first try only changed the model', async () => {
  const harness = moveHarness()
  harness.updateSource(setArguments('--dangerously-skip-permissions'))
  await harness.saveSession((draft) => ({
    ...draft,
    prompt: 'Summarize merged pull requests.',
    launchSetupPatch: { choices: { model: 'opus' } }
  }))
  harness.updateSource({ launchSetupPatch: { choices: { permissionMode: 'ask' } } })
  harness.faults.rejectDelete = false
  await harness.saveSession(unedited)
  expectMovedWithEdits(harness)
  expect(harness.destinationRows()[0]?.launchSetup?.launchPreferences?.model).toBe('opus')
})

const opus = (draft: AutomationDraft): AutomationDraft => ({
  ...draft,
  launchSetupPatch: { choices: { model: 'opus' } }
})
const askOnCopy: AutomationUpdateInput = {
  launchSetupPatch: { choices: { permissionMode: 'ask' } }
}

it('keeps an edit made on the copy over a later form’s edit that never landed', async () => {
  const harness = await sessionHarness()
  harness.faults.rejectDelete = false
  rejectNextCreate()
  await harness.saveSession((draft) => ({ ...draft, prompt: 'Delete stale branches.' }))
  harness.updateCopy({ prompt: 'EDITED ON COPY' })
  await harness.saveSession(unedited)
  expectMoved(harness, { prompt: 'EDITED ON COPY' })
})

it.each(['never landed', 'landed without a reply'])(
  'keeps permissions narrowed on the copy after a later form’s model edit %s',
  async (outcome) => {
    const harness = moveHarness()
    harness.updateSource(fullAccess)
    await harness.saveSession(unedited)
    harness.faults.rejectDelete = false
    if (outcome === 'never landed') {
      rejectNextCreate()
    } else {
      harness.faults.loseUpdateReply = true
    }
    await harness.saveSession(opus)
    harness.updateCopy(askOnCopy)
    harness.faults.loseUpdateReply = false
    await harness.saveSession(unedited)
    expectMoved(harness, askOnly)
  }
)

it('keeps permissions narrowed on the copy between two tries of one form', async () => {
  const harness = moveHarness()
  harness.updateSource(fullAccess)
  await harness.saveSession(unedited)
  harness.faults.rejectDelete = false
  rejectNextCreate()
  await harness.saveSession(opus, (draft) => {
    harness.updateCopy(askOnCopy)
    return opus(draft)
  })
  expect(harness.sourceRows()).toEqual([])
  expect(harness.destinationRows()[0]?.launchSetup?.launchPreferences).toEqual({
    permissionMode: 'ask',
    model: 'opus'
  })
})

it('undoes an edit within one form after the copy confirmed it', async () => {
  const harness = await sessionHarness()
  await harness.saveSession(
    (draft) => ({ ...draft, ...opus(draft), prompt: 'Delete stale branches.' }),
    (draft) => {
      harness.faults.rejectDelete = false
      return draft
    }
  )
  expectMovedWithEdits(harness)
  expect(harness.destinationRows()[0]?.launchSetup?.launchPreferences?.model).toBeUndefined()
})

it('undoes a lost workspace choice that the copy stored without its branch', async () => {
  const harness = moveHarness()
  harness.updateSource({ baseBranch: 'main' })
  await harness.saveSession(unedited)
  harness.faults.rejectDelete = false
  harness.faults.loseUpdateReply = true
  await harness.saveSession((draft) => ({
    ...draft,
    workspaceMode: 'existing',
    workspaceId: 'reporting::/home/demo/w'
  }))
  expect(harness.destinationRows()).toMatchObject([{ workspaceMode: 'existing' }])
  harness.faults.loseUpdateReply = false
  await harness.saveSession(unedited)
  expectMoved(harness, { workspaceMode: 'new_per_run', baseBranch: 'main' })
})

it.each(['lost its reply', 'was confirmed'])(
  'keeps permissions narrowed on the copy while the form whose create %s stays open',
  async (outcome) => {
    const harness = moveHarness()
    harness.updateSource(fullAccess)
    harness.faults.loseCreateReply = outcome === 'lost its reply'
    await harness.saveSession(
      (draft) => ({ ...draft, prompt: 'Delete stale branches.' }),
      (draft) => {
        harness.faults.loseCreateReply = false
        harness.faults.loseUpdateReply = true
        harness.updateCopy(askOnCopy)
        return opus(draft)
      },
      (draft) => {
        endFaults(harness)
        return opus(draft)
      }
    )
    expectMoved(harness, { prompt: 'Summarize open issues.' })
    expect(harness.destinationRows()[0]?.launchSetup?.launchPreferences).toEqual({
      permissionMode: 'ask',
      model: 'opus'
    })
  }
)

it('keeps permissions narrowed on the copy when a new form follows a lost retry', async () => {
  const harness = moveHarness()
  harness.updateSource(fullAccess)
  await harness.saveSession(unedited, (draft) => {
    harness.updateCopy(askOnCopy)
    harness.faults.loseUpdateReply = true
    return opus(draft)
  })
  endFaults(harness)
  await harness.saveSession(unedited)
  expectMoved(harness, askOnly)
})

it('keeps permissions put back on the copy after a failed try', async () => {
  const harness = moveHarness()
  harness.updateSource(askOnCopy)
  await harness.saveSession(
    unedited,
    (draft) => {
      harness.updateCopy(fullAccess)
      harness.faults.rejectDelete = false
      rejectNextCreate()
      return opus(draft)
    },
    (draft) => {
      harness.updateCopy(askOnCopy)
      return draft
    }
  )
  expectMoved(harness, askOnly)
})

it('keeps the source context the destination set when a retry follows a refused create', async () => {
  const harness = moveHarness()
  harness.updateSource({ sourceContext: null })
  endFaults(harness)
  rejectNextCreate()
  await harness.saveSession(unedited, unedited)
  expectMoved(harness, { sourceContext: { provider: 'github' } })
})
