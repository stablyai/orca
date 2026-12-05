import type { BackendServiceContract } from '../backend-service-registry'
import { BACKEND_SERVICE_REGISTRY } from '../backend-service-registry'

export const CATALOG_SERVICE_NAME = BACKEND_SERVICE_REGISTRY.catalog.name
export const CATALOG_WORKER_ENTRY = BACKEND_SERVICE_REGISTRY.catalog.entry
export const CATALOG_WORKER_ROLE = 'orca-worktree-catalog' as const

export const catalogServiceContract = {
  service: CATALOG_SERVICE_NAME,
  methods: {}
} as const satisfies BackendServiceContract<'catalog'>
