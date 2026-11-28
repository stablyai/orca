import {
  NATIVE_CHAT_VISUAL_ACTION_TYPE,
  NATIVE_CHAT_VISUAL_ACTION_RESULT_TYPE
} from './native-chat-visual-action'

export function nativeChatVisualActionBootstrap(enabled: boolean): string {
  return `var actionType = ${JSON.stringify(NATIVE_CHAT_VISUAL_ACTION_TYPE)}
var actionResultType = ${JSON.stringify(NATIVE_CHAT_VISUAL_ACTION_RESULT_TYPE)}
var actionSequence = 0
var pendingAction = null
if (${enabled}) window.orcaVisual = Object.freeze({
  submitAction: function (action, fields) {
    if (pendingAction) return Promise.resolve('busy')
    return new Promise(function (resolve) {
      var requestId = C.channel + '-' + (++actionSequence)
      pendingAction = { requestId: requestId, resolve: resolve }
      send({ type: actionType, request: { requestId: requestId, action: action, fields: fields } })
    })
  }
})
window.addEventListener('message', function (event) {
  var data = event.data
  if (event.source !== host || !data || data.channel !== C.channel) return
  if (data.type === actionResultType && pendingAction && data.requestId === pendingAction.requestId &&
      ['recorded', 'dismissed', 'busy', 'unconfirmed', 'invalid'].indexOf(data.status) !== -1) {
    var resolve = pendingAction.resolve
    pendingAction = null
    resolve(data.status)
  }
})`
}
