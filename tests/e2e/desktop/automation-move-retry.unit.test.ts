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
          badgeColor: '#888888',
          addedAt: 1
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
    moveAttemptsRef: { current: new Map() },
    invalidateWrittenHost: () => {}
  }
  const faults = { rejectDelete: true, loseCreateReply: false, loseUpdateReply: false }
  type Request =
    | [
        RuntimeClientTarget,
        'automation.create',
        Omit<AutomationCreateInput, 'projectId'> & {
          repo: string
          destination: AutomationDestination
        }
      ]
    | [
        RuntimeClientTarget,
        'automation.update',
        AutomationUpdatePreconditions & {
          id: string
          updates: AutomationUpdateInput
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
      const { destination: landing, repo, ...fields } = request
      const input = { ...fields, projectId: repo.slice(3) }
      const automation = createAutomation(host, input, { destination: landing })
      if (faults.loseCreateReply) {
        throw new Error('Destination create reply lost')
      }
      return { automation }
    }
    if (method === 'automation.update') {
      const automation = updateAutomation(host, request.id, request.updates, request)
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

  return {
    faults,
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
  const { faults, source, move, sourceRows, destinationRows } = moveHarness()
  const first = await move(firstInput)
  expect(first).toMatchObject({ saved: { ok: true }, originalRemoved: false })
  const copyId = destinationRows()[0]?.id
  faults.rejectDelete = false
  faults.loseUpdateReply = true
  const revised = { ...firstInput, prompt: 'Summarize open issues and pull requests.' }
  const unconfirmed = await move(revised)
  expect(unconfirmed).toMatchObject({ saved: { ok: false }, originalRemoved: false })
  expect(sourceRows()).toMatchObject([{ id: source.id }])
  expect(destinationRows()).toMatchObject([{ id: copyId, prompt: revised.prompt }])

  faults.loseUpdateReply = false
  const completed = await move(revised)
  expect(completed).toMatchObject({ saved: { ok: true }, originalRemoved: true })
  expect(sourceRows()).toEqual([])
  expect(destinationRows()).toMatchObject([
    { id: copyId, prompt: 'Summarize open issues and pull requests.' }
  ])
})

it('restores the branch and setup choice the first copy dropped for an existing workspace', async () => {
  const { faults, move, sourceRows, destinationRows } = moveHarness()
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
  expect(sourceRows()).toEqual([])
  expect(destinationRows()).toMatchObject([
    {
      workspaceMode: 'new_per_run',
      workspaceId: null,
      baseBranch: 'main',
      setupDecision: 'run',
      setupTrustHash: 'approved'
    }
  ])
})

it('never leaves the destination on wider permissions than the retry chose', async () => {
  const { faults, move, sourceRows, destinationRows } = moveHarness()
  await move({
    ...firstInput,
    launchSetupPatch: {
      copy: { surface: 'terminal', launchPreferences: { permissionMode: 'full-access' } }
    }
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
  const { faults, source, context, destination, sourceRows, destinationRows } = moveHarness()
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
  expect(sourceRows()).toEqual([])
  expect(destinationRows()).toHaveLength(1)
  expect(destinationRows()).toMatchObject([
    { id: copyId, prompt: 'Summarize merged pull requests.' }
  ])
})
