import type {
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot
} from '../../remote-runtime/host-catalog/remote-server-update'

export type UpdaterRpcResults = {
  'updater.check': RemoteServerUpdaterSnapshot
  'updater.download': RemoteServerUpdaterSnapshot
  'updater.getStatus': RemoteServerUpdaterSnapshot
  'updater.install': RemoteServerUpdateInstallResult
}
