import { wslSetVersion2Command } from './wsl-set-version-command'
import { quotePowerShellLiteral } from '../../shell/launch/powershell-native-argument'

export { wslSetVersion2Command }

// One English table for WSL host refusals and status details: main builds the English wire text, the renderer translates by code.
export const WSL_HOST_ADD_REFUSAL_COPY = {
  turnedOff: 'WSL hosts are turned off in Settings → Remote Orca servers.',
  newWorkPaused:
    'Adding WSL hosts and moving projects onto them is paused in this build. Your saved WSL hosts keep working.',
  serverFilesMissing: 'This build of Orca can’t run WSL hosts (server files missing).',
  alreadyAdded: '{{distro}} is already a host.',
  distroStopped: '{{distro}} stopped since the list was read. Choose Start and add to start it.',
  distroStoppedInSetUp:
    '{{distro}} stopped while Orca was setting it up. Add it again to start it.',
  distroUnverifiable:
    'WSL didn’t answer whether {{distro}} is running. Refresh the list, or add it from the dialog, which starts it if needed.',
  setUpCommandFailed: 'Orca couldn’t finish setting up {{distro}}. Try again.',
  setUpCommandUnanswered:
    '{{distro}} didn’t answer in time while Orca was setting it up. Try again.',
  distroListUnavailable:
    'Windows didn’t give Orca its list of installed WSL distros. Try again in a moment.',
  wsl1: '{{distro}} runs WSL 1, which Orca no longer supports. Convert it to WSL 2 in a Windows terminal with: {{command}}',
  notRegistered:
    '{{distro}} is not an installed WSL distro. Run {{command}} in a Windows terminal to see the installed ones, or reinstall it and try again.',
  serverManagedOverSsh:
    'Orca can’t set up a WSL host in {{distro}} while its Orca server is saved as “{{server}}”, which this computer manages over SSH. You can find that server in Settings → Remote Orca Servers. To use a WSL host instead, save your open files on that server and close its terminals and chat tabs. Then choose Stop… for it and add {{distro}} again. Its projects and chats stay in the distro. Tabs and unsaved editor text saved on this computer for that server are lost.',
  serverPairedByLink:
    'Orca can’t set up a WSL host in {{distro}} while its Orca server is saved as “{{server}}”, which you paired with this computer. You can find that server in Settings → Remote Orca Servers.',
  serverSavedHere:
    'Orca can’t set up a WSL host in {{distro}} while its Orca server is saved on this computer as “{{server}}”.',
  nodeDownload:
    'Orca couldn’t download Node.js for the {{distro}} host. Check your network or proxy, or set a Node.js download mirror.',
  nodeDownloadMirrorTried:
    'Orca couldn’t download Node.js for the {{distro}} host, including from your Node.js download mirror. Check your network or proxy, and the mirror setting.',
  nodeDownloadNoMirror:
    'Orca couldn’t download Node.js for the {{distro}} host. Check your network or proxy, then try again.',
  diskFull:
    '{{distro}} doesn’t have enough free disk space for Orca’s server. Free up space in {{distro}}, then try again.'
} as const

export type WslHostAddRefusalCode = keyof typeof WSL_HOST_ADD_REFUSAL_COPY

export const WSL_HOST_STATUS_DETAIL_COPY = {
  runningListUnavailable: 'Windows didn’t report whether the distro is running.',
  guestUnanswered: 'The distro is running but didn’t answer Orca’s check.',
  orcadUnanswered: 'Orca’s server in the distro didn’t answer.',
  restartGaveUp: {
    one: 'Could not restart the Orca server in {{distro}} after {{count}} attempt',
    other: 'Could not restart the Orca server in {{distro}} after {{count}} attempts'
  },
  serviceUnconfirmed: 'The WSL service did not confirm whether the distro runs.',
  distroStoppedMeanwhile:
    '{{distro}} stopped before Orca was done. Orca starts it again only when you ask it to.',
  removeCommandFailed: 'Orca couldn’t confirm that its server in {{distro}} stopped.',
  removeCommandUnanswered: '{{distro}} didn’t answer in time while Orca was stopping its server.',
  peerCheckFailed:
    'Orca couldn’t ask the WSL host whether another Orca on this computer still uses it: {{detail}}',
  restartChatsRunning: {
    one: 'Nothing was ended: this host still has {{count}} running chat. Close it first, then try again. Closed chats stay in history. A bot’s chat keeps running when its tab is closed; it stops when idle, as set in “Stop idle agents after”. If that is set to Never, change it first.',
    other:
      'Nothing was ended: this host still has {{count}} running chats. Close them first, then try again. Closed chats stay in history. A bot’s chat keeps running when its tab is closed; it stops when idle, as set in “Stop idle agents after”. If that is set to Never, change it first.'
  },
  restartCountUnanswered:
    'Nothing was ended: Orca’s server didn’t say what runs on this host. Try again in a moment.',
  removeChatsRunning: {
    one: 'Orca didn’t remove the host and ended nothing: it still has {{count}} running chat. Close the chat, then remove it again. If the host is disconnected, connect it first. Closed chats stay in history. A bot’s chat keeps running when its tab is closed; it stops when idle, as set in “Stop idle agents after”. If that is set to Never, change it first.',
    other:
      'Orca didn’t remove the host and ended nothing: it still has {{count}} running chats. Close the chats, then remove it again. If the host is disconnected, connect it first. Closed chats stay in history. A bot’s chat keeps running when its tab is closed; it stops when idle, as set in “Stop idle agents after”. If that is set to Never, change it first.'
  },
  removalUnrecorded: 'Orca couldn’t record what this Remove left running: {{detail}}',
  serverIdentityReset:
    'It runs a reset or reinstalled server, not the one this desktop paired with. Add the host again to pair with it.',
  runsAsOtherUser: 'Runs as {{user}}. To use {{defaultUser}}, remove the host and add it again.',
  installLockWait: {
    one: 'Waiting for another Orca install in this distro to finish. If it doesn’t, Orca takes over in about {{count}} minute.',
    other:
      'Waiting for another Orca install in this distro to finish. If it doesn’t, Orca takes over in about {{count}} minutes.'
  },
  installLockWaitGivesUp: {
    one: 'Waiting for another Orca install in this distro to finish. If it doesn’t, Orca stops waiting in about {{count}} minute.',
    other:
      'Waiting for another Orca install in this distro to finish. If it doesn’t, Orca stops waiting in about {{count}} minutes.'
  },
  installLockWaitHolderGone:
    'The other Orca install in this distro stopped. Orca takes over in a few seconds.',
  downloadingNode:
    'Downloading Node.js, which the Orca server needs. This can take several minutes on a slow connection.',
  downloadingNodeSized:
    'Downloading Node.js ({{mb}} MB), which the Orca server needs. This can take several minutes on a slow connection.',
  setAsideServerRunning:
    'An Orca server is still running in {{distro}} (process {{pid}}). Close Orca anywhere else it’s connected to {{distro}}. If the server keeps running, stop it with `kill {{pid}}` in {{distro}}. That also ends its open terminals and agents. Then try again.',
  setAsidePortHere: 'A program in {{distro}} is using port {{port}}. Close it, then try again.',
  setAsidePortOtherDistro:
    'A program in another WSL distro is using port {{port}}. Close it, then try again.',
  setAsidePortInUse:
    'A program in {{distro}} or another WSL distro is using port {{port}}. Close it, then try again.',
  setAsideHolderUnproven:
    'Orca can’t confirm that the last server using this data has stopped. Close Orca anywhere else it’s connected to {{distro}}, then try again.',
  setAsideOtherDisk:
    'Orca’s data for {{distro}} is on a separate disk that another distro may be using. Move {{folder}} to the distro’s own disk, then try again.',
  setAsideNoNetworkList:
    'Orca couldn’t check {{distro}}: its network connections couldn’t be read. Nothing was changed. If this keeps happening, try `wsl --shutdown` in Windows, then connect again. That also stops every other distro and Docker Desktop.',
  setAsideNoProcessList:
    'Orca couldn’t check {{distro}}: its running programs couldn’t be read. Nothing was changed. If this keeps happening, try `wsl --shutdown` in Windows, then connect again. That also stops every other distro and Docker Desktop.',
  setAsideContainer:
    'Orca couldn’t check {{distro}}: Orca is also running in a container there. Nothing was changed. Close it in the container, then try again.',
  setAsideUnanswered:
    'Orca couldn’t check {{distro}}: the earlier server didn’t give a clear answer. Nothing was changed. Close Orca anywhere else it’s connected to {{distro}}, then try again. If this keeps happening, run `wsl --shutdown` in Windows and connect again. That also stops every other distro and Docker Desktop.',
  setAsideMoveFailed:
    'Orca couldn’t check {{distro}}: the old files couldn’t be moved. Nothing was changed. Make sure its disk isn’t full or read-only, then try again.',
  setAsideUnfinished:
    'Orca couldn’t check {{distro}}: something changed during the check. Nothing was changed. Try again.',
  unrecordedServer:
    'Another Orca server is running in {{distro}}, and Orca can’t confirm it’s safe to use. If Orca is connected to {{distro}} from somewhere else, close it there and try again. If that doesn’t help, save your work in {{distro}}, run `{{command}}` in PowerShell, then try again. This ends everything running in {{distro}}.',
  unrecordedServerBusy:
    'The Orca server in {{distro}} was changing while Orca tried to connect. Wait a moment, then try again.'
} as const

export type WslHostStatusDetailCode = keyof typeof WSL_HOST_STATUS_DETAIL_COPY

export type WslHostCopyParams = Record<string, string | number>

/** A coded English sentence: `text` for older readers, `code`/`params` for translation. */
export type WslHostCodedText = { text: string; code: string; params?: WslHostCopyParams }

export const WSL_LIST_DISTROS_COMMAND = 'wsl --list --verbose'

// One pass, so a distro name containing "{{detail}}" stays verbatim.
function fillWslHostCopy(template: string, values: WslHostCopyParams): string {
  return template.replace(/\{\{(\w+)\}\}/g, (slot, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : slot
  )
}

/** Commands stay out of translation; they derive from the distro on both sides. */
function wslHostAddRefusalValues(
  code: WslHostAddRefusalCode,
  params: WslHostCopyParams
): WslHostCopyParams {
  if (code === 'wsl1' && typeof params.distro === 'string') {
    return { ...params, command: wslSetVersion2Command(params.distro) }
  }
  return code === 'notRegistered' ? { ...params, command: WSL_LIST_DISTROS_COMMAND } : params
}

export function wslHostAddRefusalText(
  code: WslHostAddRefusalCode,
  params: WslHostCopyParams = {}
): WslHostCodedText {
  const text = fillWslHostCopy(
    WSL_HOST_ADD_REFUSAL_COPY[code],
    wslHostAddRefusalValues(code, params)
  )
  return { text, code, ...(Object.keys(params).length > 0 ? { params } : {}) }
}

export function wslHostStatusDetailText(
  code: WslHostStatusDetailCode,
  params: WslHostCopyParams = {}
): WslHostCodedText {
  const entry = WSL_HOST_STATUS_DETAIL_COPY[code]
  const template = typeof entry === 'string' ? entry : params.count === 1 ? entry.one : entry.other
  const text = fillWslHostCopy(template, params)
  return { text, code, ...(Object.keys(params).length > 0 ? { params } : {}) }
}

export function wslHostUnrecordedServerText(distro: string, passing: boolean): WslHostCodedText {
  const name = /^[\w.-]+$/.test(distro) ? distro : quotePowerShellLiteral(distro)
  return passing
    ? wslHostStatusDetailText('unrecordedServerBusy', { distro })
    : wslHostStatusDetailText('unrecordedServer', { distro, command: `wsl --terminate ${name}` })
}

/** What a connect waits for while another install holds the server's install lock. */
export function wslHostInstallLockWaitText(wait: {
  takeoverInMs: number | null
  givesUpInMs: number
  holderGone?: boolean
}): WslHostCodedText {
  const minutes = (ms: number) => Math.max(1, Math.ceil(ms / 60_000))
  if (wait.holderGone && wait.takeoverInMs !== null) {
    return wslHostStatusDetailText('installLockWaitHolderGone')
  }
  return wait.takeoverInMs === null
    ? wslHostStatusDetailText('installLockWaitGivesUp', { count: minutes(wait.givesUpInMs) })
    : wslHostStatusDetailText('installLockWait', { count: minutes(wait.takeoverInMs) })
}

export function wslHostNodeDownloadText(totalBytes: number | null): WslHostCodedText {
  return totalBytes === null
    ? wslHostStatusDetailText('downloadingNode')
    : wslHostStatusDetailText('downloadingNodeSized', {
        mb: Math.max(1, Math.round(totalBytes / 1_000_000))
      })
}

/** A coded Remove stop reason: English `reason` for older readers, code and params to translate it. */
export function wslHostServerStopReason(
  code: WslHostStatusDetailCode,
  params?: WslHostCopyParams
): { reason: string; reasonCode: string; reasonParams?: WslHostCopyParams } {
  const { text, params: reasonParams } = wslHostStatusDetailText(code, params)
  return { reason: text, reasonCode: code, ...(reasonParams ? { reasonParams } : {}) }
}
