import { helmValue, renderHelmSets, shellWord } from '../helm/helm-command-words'
import { pinnedChartRef } from '../worker-join/worker-chart-pin'

/** What the Create coordinator form asks; every field starts at COORDINATOR_INSTALL_DEFAULTS. */
export type CoordinatorInstallForm = {
  name: string
  namespace: string
  /** IP or DNS name clients dial; it goes into every pairing link. */
  address: string
  port: number
  /** Kubernetes quantity, e.g. 20Gi. Storage is never optional. */
  storageSize: string
  /** Empty = the cluster default. */
  storageClass: string
  /** repository@sha256:<64 hex>. */
  image: string
  ha: boolean
  s3: { endpoint: string; bucket: string; credentialsSecret: string }
}

export type CoordinatorChart = { ref: string; version: string }

export type CoordinatorInstallField =
  | 'name'
  | 'namespace'
  | 'address'
  | 'port'
  | 'storageSize'
  | 'storageClass'
  | 'image'
  | 's3.endpoint'
  | 's3.bucket'
  | 's3.credentialsSecret'

export const COORDINATOR_CHART_NAME = 'orca-coordinator'

export const COORDINATOR_INSTALL_DEFAULTS: Omit<CoordinatorInstallForm, 'image' | 'address'> = {
  name: 'orca-coordinator',
  namespace: 'orca-coordinator',
  port: 6768,
  storageSize: '20Gi',
  storageClass: '',
  ha: false,
  s3: { endpoint: '', bucket: 'orca-coordinator-replica', credentialsSecret: 'orca-coordinator-s3' }
}

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]{0,38}[a-z0-9])?$/
const NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/
const SECRET_NAME = /^[a-z0-9]([-.a-z0-9]{0,251}[a-z0-9])?$/
const QUANTITY = /^[1-9][0-9]{0,5}(Mi|Gi|Ti)$/
const IMAGE = /^[a-z0-9][a-z0-9._/:-]{0,254}@sha256:[0-9a-f]{64}$/
// An IP only (IPv6 optionally bracketed): join links carry private IPs, so a DNS name leaves the coordinator without pools.
const IP_ADDRESS = /^(\[[0-9a-fA-F:.]+\]|[0-9a-fA-F:]+:[0-9a-fA-F:.]*|\d{1,3}(\.\d{1,3}){3})$/
const BUCKET = /^[a-z0-9][-.a-z0-9]{1,61}[a-z0-9]$/

function isHttpsOrHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname !== ''
  } catch {
    return false
  }
}

/** Every field that blocks the command; empty when it can be copied (the UI says why per field). */
export function coordinatorInstallProblems(
  form: CoordinatorInstallForm
): CoordinatorInstallField[] {
  const checks: [CoordinatorInstallField, boolean][] = [
    ['name', DNS_LABEL.test(form.name)],
    ['namespace', NAMESPACE.test(form.namespace)],
    ['address', IP_ADDRESS.test(form.address.trim())],
    ['port', Number.isInteger(form.port) && form.port >= 1 && form.port <= 65535],
    ['storageSize', QUANTITY.test(form.storageSize)],
    ['storageClass', form.storageClass === '' || SECRET_NAME.test(form.storageClass)],
    ['image', IMAGE.test(form.image)]
  ]
  const store: [CoordinatorInstallField, boolean][] = form.ha
    ? [
        ['s3.endpoint', isHttpsOrHttpUrl(form.s3.endpoint)],
        ['s3.bucket', BUCKET.test(form.s3.bucket)],
        ['s3.credentialsSecret', SECRET_NAME.test(form.s3.credentialsSecret)]
      ]
    : []
  return [...checks, ...store].filter(([, ok]) => !ok).map(([field]) => field)
}

/** The coordinator chart sits next to the worker pool chart, published at the same version. */
export function coordinatorChartOf(
  workerChart: { ref: string; version: string } | null
): CoordinatorChart | null {
  if (!workerChart || !workerChart.ref.startsWith('oci://')) {
    return null
  }
  const slash = workerChart.ref.lastIndexOf('/')
  return slash > 'oci://'.length
    ? {
        ref: `${workerChart.ref.slice(0, slash)}/${COORDINATOR_CHART_NAME}`,
        version: workerChart.version
      }
    : null
}

/** ws://<address>:<port>, IPv6 bracketed: the endpoint pairing links carry. */
export function coordinatorEndpoint(
  form: Pick<CoordinatorInstallForm, 'address' | 'port'>
): string {
  const host = form.address.trim()
  const bracketed = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `ws://${bracketed}:${form.port}`
}

/** Chart values the form sets (no secret among them). */
export function coordinatorChartValues(form: CoordinatorInstallForm): [string, unknown][] {
  const at = form.image.indexOf('@')
  const store: [string, unknown][] = form.ha
    ? [
        ['ha.s3.endpoint', form.s3.endpoint],
        ['ha.s3.bucket', form.s3.bucket],
        ['ha.s3.credentialsSecret', form.s3.credentialsSecret]
      ]
    : []
  return [
    ['image.repository', form.image.slice(0, at)],
    ['image.digest', form.image.slice(at + 1)],
    ['service.address', form.address.trim()],
    ['service.port', form.port],
    ['persistence.size', form.storageSize],
    ['persistence.storageClass', form.storageClass],
    ['ha.enabled', form.ha],
    ...store
  ]
}

function assertCopyable(form: CoordinatorInstallForm): void {
  const fields = coordinatorInstallProblems(form)
  if (fields.length > 0) {
    throw new Error(`Fix these fields first: ${fields.join(', ')}`)
  }
}

const BOOTSTRAP_LINK = /^orca:\/\/pair\?bootstrap=[A-Za-z0-9_-]+$/

/** The Secret the install command creates for the link; the chart reads it as pairing.existingSecret. */
export function coordinatorPairingSecret(name: string): string {
  return `${name}-pairing`
}

/**
 * The commands that install the coordinator: namespace, the one-time pairing link as a Secret (from
 * stdin, so it is never a command-line argument or a Helm value), then the chart. The link is a
 * secret: this text is copied, never shown.
 */
export function renderCoordinatorInstallCommand(
  form: CoordinatorInstallForm,
  chart: CoordinatorChart,
  bootstrapLink: string
): string {
  assertCopyable(form)
  if (!BOOTSTRAP_LINK.test(bootstrapLink)) {
    throw new Error('Not an install link')
  }
  const namespace = shellWord(form.namespace)
  const secret = coordinatorPairingSecret(form.name)
  return [
    `kubectl create namespace ${namespace} --dry-run=client -o yaml | kubectl apply -f -`,
    `kubectl -n ${namespace} create secret generic ${shellWord(secret)} --from-file=link=/dev/stdin --dry-run=client -o yaml <<'ORCA_INSTALL_LINK' | kubectl apply -f -`,
    bootstrapLink,
    'ORCA_INSTALL_LINK',
    [
      `helm upgrade --install ${shellWord(form.name)} ${shellWord(pinnedChartRef(chart))}`,
      `--namespace ${namespace}`,
      ...renderHelmSets(coordinatorChartValues(form)),
      `--set-string ${shellWord(`pairing.existingSecret=${helmValue(secret)}`)}`
    ].join(' \\\n  ')
  ].join('\n')
}

/** Applies an edited form to an installed coordinator; the pairing link it was installed with stays. */
export function renderCoordinatorUpgradeCommand(
  form: CoordinatorInstallForm,
  chart: CoordinatorChart
): string {
  assertCopyable(form)
  return [
    `helm upgrade ${shellWord(form.name)} ${shellWord(pinnedChartRef(chart))}`,
    `--namespace ${shellWord(form.namespace)} --reuse-values`,
    ...renderHelmSets(coordinatorChartValues(form))
  ].join(' \\\n  ')
}
