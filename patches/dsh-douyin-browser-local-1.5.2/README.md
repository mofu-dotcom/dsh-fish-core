# Optional Douyin integration patch (for dsh-douyin-browser-local@1.5.2)

Fish Core itself works without this patch for Bilibili and the core tools.
These files add the fish-core memory bridge, one-shot background-send approval,
task grants, and the 3 task tools to the separate third-party plugin.

## Included

Copy the files in `files/` over a clean install of
`dsh-douyin-browser-local@1.5.2` (same directory as the package's
`dsh-plugin.mjs`):

- `dsh-plugin.mjs`
- `tool-definitions.mjs`
- `chat-service.mjs`
- `autonomous-watch.mjs`
- `core.mjs`
- `chat-agent.mjs`
- `public-comment-agent.mjs`
- `outbound-approval.mjs` (new)
- `task-grants.mjs` (new)
- `fish-core-bridge.mjs` (new)

The original package is MIT licensed (author: LockyBee, upstream:
`github.com/LockyBee/dsh-douyin-agent`). Keep its LICENSE and copyright.
Back up the installed file before replacing; a reinstall or update overwrites
these patches.

## Enable the memory bridge

Create `state/fish-bridge.json` in the plugin directory:

```json
{
  "version": 1,
  "enabled": true,
  "dbPath": "C:/path/to/fish-core-room/.fish-core/fish-core.sqlite",
  "modulePath": "C:/path/to/fish-core/lib/external-memory.js",
  "characterId": "<your fish character_id>"
}
```

Without this file the base plugin still runs with its original persona/memory.
All automatic switches (video/chat/friend-interactions) must remain off unless
you turn them on deliberately in the plugin settings.

## Manual re-apply note

Modified files carry import query versions (for example `?v=19`) to defeat
DSH's ESM reload cache. If you apply only some files, keep the imports and
versions consistent, then reload/restart DSH.

The patch is a source overlay, not a published plugin. Do not assume it is
compatible with a future version of the upstream plugin.
