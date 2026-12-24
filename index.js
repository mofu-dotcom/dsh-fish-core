/**
 * Fish Core — DSH host entry.
 *
 * Wires the single character store into the DSH host:
 *   1. model tools (fish_*)
 *   2. a room-only system-prompt section: onboarding guide, then the active fish context
 *   3. a session/created hook that starts onboarding in a new fish-room conversation
 */
import { dirname, resolve } from 'node:path'

import { FishCore } from './lib/core.js'
import { createBilibiliToolDefinitions } from './lib/bilibili-tools.js?v=3'
import { createBilibiliWebTools } from './lib/bilibili-web-publish.js?v=2'
import { createDouyinConfirmPublishTool, createDouyinPublishTool, createDouyinVerifySmsTool } from './lib/douyin-publish.js?v=12'
import { createFeaturesTool, featureGate, featureGuide, getFeatureState } from './lib/features.js'
import { FEATURE_GUIDE, FEATURE_KICKOFF, ONBOARDING_GUIDE, ONBOARDING_KICKOFF, isRoomSession, pickNewUserSessionTitle } from './lib/onboarding.js?v=3'
import { createFishToolDefinitions } from './lib/tools.js'
import { createPublishFormTool, PUBLISH_GUIDE } from './lib/publish-forms.js?v=4'

export const name = 'fish-core'
export const inject = ['tools', 'systemPrompt', 'sessionController', 'approval']

export function apply(ctx, config = {}) {
  const core = new FishCore({
    dbPath: config.dbPath,
    dataDir: config.dataDir,
  })
  const dataDir = config.dataDir
    ? resolve(config.dataDir)
    : (core.dbPath && core.dbPath !== ':memory:' ? dirname(core.dbPath) : null)
  const roomPath = dataDir ? resolve(dirname(dataDir)) : null
  const timers = new Set()

  ctx.effect(() => () => {
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    try {
      core.close()
    } catch {
      // The host may dispose plugins after its storage has already closed.
    }
  })

  const tools = [
    ...createFishToolDefinitions(core),
    ...featureGate(core, 'bilibili', [
      ...createBilibiliToolDefinitions(core, {
        dataDir,
        approval: ctx.approval,
        logger: ctx.logger,
        getSpeechToText: () => (typeof ctx.get === 'function' ? ctx.get('speechToText') : undefined),
      }),
      ...createBilibiliWebTools({ dataDir }),
    ]),
    ...featureGate(core, 'douyin', [createDouyinPublishTool(ctx), createDouyinConfirmPublishTool(), createDouyinVerifySmsTool()]),
    createPublishFormTool(),
    createFeaturesTool(core),
  ]
  for (const tool of tools) {
    ctx.effect(() => ctx.tools.register(tool))
  }

  if (ctx.systemPrompt?.section) {
    ctx.effect(() => ctx.systemPrompt.section({
      name: 'fish-core:character',
      order: 12000,
      text: (context) => {
        if (!isRoomSession(context?.session, roomPath)) return ''
        const active = core.getActiveCharacterId()
        if (!active) return ONBOARDING_GUIDE
        const features = getFeatureState(core).configured ? featureGuide(core) : FEATURE_GUIDE
        return `${core.buildContext(active, { channel: 'dsh', audience: { type: 'owner' } }).text}\n\n${features}\n\n${PUBLISH_GUIDE}`
      },
    }))
  }

  async function kickoff(sessionId, kind) {
    const marker = `${kind}:${sessionId}`
    const text = kind === 'onboarding' ? ONBOARDING_KICKOFF : FEATURE_KICKOFF
    try {
      const skipped = kind === 'onboarding'
        ? core.listCharacters().length > 0
        : getFeatureState(core).configured
      if (skipped) {
        core._setSetting(marker, 'skipped')
        return
      }
      const controller = ctx.sessionController ?? ctx.get?.('sessionController')
      if (!controller?.prompt) throw new Error('sessionController 不可用')
      await controller.prompt({
        requestId: `fish-core:${kind}:${sessionId}`,
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text }],
      }, AbortSignal.timeout(30_000))
      core._setSetting(marker, 'sent')
      ctx.logger?.info?.(`[fish-core] ${kind} kickoff sent → ${sessionId}`)
    } catch (error) {
      core._setSetting(marker, `failed:${String(error?.message ?? error).slice(0, 500)}`)
      ctx.logger?.warn?.(`[fish-core] ${kind} kickoff failed: ${String(error?.message ?? error)}`)
    }
  }

  function scheduleKickoff(sessionId, kind) {
    const marker = `${kind}:${sessionId}`
    if (core._getSetting(marker)) return
    core._setSetting(marker, 'pending')
    const timer = setTimeout(() => {
      timers.delete(timer)
      void kickoff(sessionId, kind)
    }, 250)
    timers.add(timer)
  }

  if (typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('session/created', (session) => {
      // session/created is synchronous and read-only: never await here.
      if (!isRoomSession(session, roomPath)) return
      const hasCharacter = core.listCharacters().length > 0
      if (!hasCharacter) {
        try {
          const sessionTitle = ctx.get?.('sessionTitle')
          if (sessionTitle?.rename && !sessionTitle.get?.(session)?.title) {
            sessionTitle.rename(session, pickNewUserSessionTitle())
          }
        } catch (error) {
          ctx.logger?.warn?.(`[fish-core] new-user session title failed: ${String(error?.message ?? error)}`)
        }
        return scheduleKickoff(session.id, 'onboarding')
      }
      if (getFeatureState(core).configured) return
      scheduleKickoff(session.id, 'features')
    }))
  }

  ctx.logger?.info?.(`[fish-core] ready · tools=${tools.map((tool) => tool.name).join(', ')} · room=${roomPath || '(none)'}`)
}
