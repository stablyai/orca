# Settings

This guide covers settings in `GlobalSettings`. First decide who needs its value:

| Who needs the value                                              | Kind            | Do     | Example                              |
| ---------------------------------------------------------------- | --------------- | ------ | ------------------------------------ |
| Only this computer, and it is a path, command, account or secret | Neither         | -      | `androidSdkPath`                     |
| Only this computer, and it is a preference people may share      | Portable        | Step 4 | `editorHighlightAmbiguousCharacters` |
| The machine that does the work, which may be a remote server     | Host-owned      | Step 5 | `experimentalShallowCloneRepack`     |
| Phones, which follow this computer's choice                      | Client-readable | Step 8 | `nativeChatLinkBareGitHubReferences` |

A portable setting can also be host-owned or client-readable. A host-owned one is in the `settings.get` reply already, so it needs no entry in step 8.

To add a setting, do steps 1 to 3, 6 and 7, and the step of each kind it is:

1. **Type.** Add the key to the settings type its feature owns, such as [`editor-save-settings.ts`](../editor/saving/editor-save-settings.ts). A feature without one gets its own type, joined into `GlobalSettingsBase` in [`global-settings-base.ts`](./global-settings-base.ts). Make the key optional: older profiles and hosts do not have it.
2. **Default.** Set it in [`default-global-settings.ts`](./default-global-settings.ts), or in the file it spreads in for experiments, links and chat.
3. **Existing profiles.** A saved profile without the key gets the default too, so a default that changes behavior reaches everyone who updates. If only new profiles should get it, add it to [`new-profile-cohort-seeds.ts`](../../main/persistence/loading-store/profile-loading/new-profile-cohort-seeds.ts) and to a step in [`loaded-cohort-migrations.ts`](../../main/persistence/loading-store/profile-loading/loaded-cohort-migrations.ts) that applies it. A value that needs checking or migrating on load goes through [`normalize-loaded-global-settings.ts`](../../main/persistence/loading-store/profile-loading/normalize-loaded-global-settings.ts).
4. **Portable.** These settings live in the user's `settings.json`, which people share as dotfiles. List the setting in [`portable-settings.ts`](./settings-file/portable-settings.ts) with its name in the file and a check for its value, and add it to [`settings.mdx`](../../../docs/site/content/docs/settings.mdx). The comment above the list says how to name it and what must stay out.
5. **Host-owned.** The setting is saved on the host that does the work. Add one entry to `HOST_OWNED_SETTINGS` in [`host-owned-settings.ts`](./host-owned-settings.ts), such as `yourKey: hostSwitch(false)`, or `hostSetting(() => schema, fallback)` for anything but on/off. The fallback is what the host acts on when its profile has no usable value; for a switch, use the default from step 2. That one entry puts it in the `settings.get` reply, lets `settings.update` change it, and adds it to the settings the runtime can read. If it limits what agents may do, also list it in `PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS`. The row reads and writes it with [`useHostSetting`](../../renderer/src/components/settings/host-scope/use-host-setting.ts), and must handle a host too old to know it; [`HostExperimentalSetting`](../../renderer/src/components/settings/advanced/HostExperimentalSetting.tsx) and [`NativeChatHostSwitchSetting`](../../renderer/src/components/settings/chat/NativeChatHostSwitchSetting.tsx) do both for any switch declared there.
6. **Row, anchor and search entry.** Wrap the row in [`SearchableSetting`](../../renderer/src/components/settings/section-layout/SearchableSetting.tsx) with a stable `id`, which links and search scroll to. Add the same title, description and keywords to the section's `*-search.ts` file. For a General setting, see [`general-setting-anchors.ts`](../../renderer/src/components/settings/general/general-setting-anchors.ts).
7. **Text.** Run `pnpm sync:localization-catalog` to add the new strings to `en.json`.
8. **Client-readable.** Add one entry to [`client-readable-setting-declarations.ts`](../rpc-contract/client-ui/client-readable-setting-declarations.ts), such as `yourKey: ON_UNLESS_OFF`. That puts it in the `settings.get` reply, the client's type and the runtime's store type.
   - **Read only?** The type check then asks for `leftOutOfUpdateReply`. Answer `true`, or an older paired browser would overwrite its own value when another setting is saved.
   - **May the phone change it?** Add it to `SettingsUpdate` in [`client-settings-params.ts`](../rpc-contract/client-ui/client-settings-params.ts), which lists what `settings.update` accepts.
   - **Yes/no?** `windowMustSendBoolean: true` ignores any other value from this computer's window.
   - **Needs more than its own saved value?** Leave it out of the table. Work it out in `get()` in [`runtime-client-settings.ts`](../../main/runtime/client/settings/runtime-client-settings.ts), and add it to `RuntimeClientSettings` in [`client-settings-rpc-results.ts`](../rpc-contract/client-ui/client-settings-rpc-results.ts).
   - **Should a paired browser use it too?** When it reads its settings it keeps its own value, unless you copy the computer's in `hostSettingsKeptByBrowser` in [`web-preferences-store.ts`](../../renderer/src/web/preload-api/preferences/web-preferences-store.ts). If the browser can change it, send the change in `syncRuntimeBackedSettings` there.
   - **On the phone,** read it in a host query with `signal: settingsSignal(['yourKey'])`, which rereads when the setting changes, as in [`use-mobile-native-chat-bare-github-references.ts`](../../../mobile/src/session/native-chat/preferences/use-mobile-native-chat-bare-github-references.ts). The read it calls is declared in [`mobile-native-chat-host-preference-operations.ts`](../../../mobile/src/session/native-chat/preferences/mobile-native-chat-host-preference-operations.ts). An older computer does not send the key, so give it a default there too.

A missing default gives no type error.

For a whole row to copy, see [`EditorAmbiguousCharactersSetting.tsx`](../../renderer/src/components/settings/editor/EditorAmbiguousCharactersSetting.tsx).
