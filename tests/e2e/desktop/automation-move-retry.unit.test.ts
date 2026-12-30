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

it('keeps revised edits when a cross-host move is retried after a failed deletion', async () => {
  const sourceStore = store('runtime')
  const destinationStore = store('desktop')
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
  expect(destination.status).toBe('ready')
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
  let rejectDelete = true
  let loseUpdateReply = true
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
    const host = target.kind === 'local' ? destinationStore : sourceStore
    if (method === 'automation.create') {
      const { destination: landing, repo, ...fields } = request
      const input = { ...fields, projectId: repo.slice(3) }
      return { automation: createAutomation(host, input, { destination: landing }) }
    }
    if (method === 'automation.update') {
      const automation = updateAutomation(host, request.id, request.updates, request)
      if (loseUpdateReply) {
        throw new Error('Destination update reply lost')
      }
      return { automation }
    }
    if (method === 'automation.delete') {
      if (rejectDelete) {
        throw new Error('Source refused deletion')
      }
      deleteAutomation(host, request.id)
      return {}
    }
    return { automations: listAutomations(host.state) }
  })

  const first = await moveAutomationToDestination(context, source, destination, firstInput)
  expect(first).toMatchObject({ saved: { ok: true }, originalRemoved: false })
  const copyId = listAutomations(destinationStore.state)[0]?.id
  rejectDelete = false
  const revised = { ...firstInput, prompt: 'Summarize open issues and pull requests.' }
  const unconfirmed = await moveAutomationToDestination(context, source, destination, revised)
  expect(unconfirmed).toMatchObject({ saved: { ok: false }, originalRemoved: false })
  expect(listAutomations(sourceStore.state)).toMatchObject([{ id: source.id }])
  expect(listAutomations(destinationStore.state)).toMatchObject([
    { id: copyId, prompt: revised.prompt }
  ])

  loseUpdateReply = false
  const completed = await moveAutomationToDestination(context, source, destination, revised)
  expect(completed).toMatchObject({ saved: { ok: true }, originalRemoved: true })
  expect(listAutomations(sourceStore.state)).toEqual([])
  expect(listAutomations(destinationStore.state)).toMatchObject([
    { id: copyId, prompt: 'Summarize open issues and pull requests.' }
  ])
})
