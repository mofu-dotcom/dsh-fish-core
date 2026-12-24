import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

import {
  beginBiliQrLogin,
  createBiliAuthStore,
  createBiliClient,
  pollBiliQrLogin,
} from './bilibili.js'
import {
  BiliUploadError,
  createBiliUploader,
  normalizePublishFields,
  publicPublishPreview,
} from './bilibili-upload.js'
import {
  TRANSCRIPT_VERSION,
  createTranscriptCache,
  searchTranscript,
  sliceTranscript,
  transcriptSummary,
} from './bilibili-transcript.js'
import {
  FFMPEG_PACKAGE,
  MODEL_DOWNLOAD_BYTES,
  LocalAsrError,
  getAsrStatus,
  installFfmpeg,
  prepareSenseVoice,
  transcribeBilibiliAudio,
} from './local-asr.js'

const objectOutput = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

async function loadQrCode() {
  try {
    return (await import('qrcode')).default
  } catch (error) {
    // Linked packages resolve from their real workspace path; DSH installs
    // declared dependencies in the profile's node_modules. Fall back there.
    const profileDir = process.env.DSH_PROFILE_DIR
      || (process.env.DSH_HOME ? join(process.env.DSH_HOME, 'profiles', process.env.DSH_PROFILE || 'desktop') : '')
    if (profileDir) return createRequire(join(profileDir, 'package.json'))('qrcode')
    throw error
  }
}

async function writeQrFile(dataDir, url) {
  const qr = await loadQrCode()
  const svg = await qr.toString(url, { type: 'svg', margin: 1, width: 320 })
  mkdirSync(dataDir, { recursive: true })
  const svgPath = join(dataDir, 'bilibili-login.svg')
  const htmlPath = join(dataDir, 'bilibili-login.html')
  writeFileSync(svgPath, svg, 'utf8')
  writeFileSync(htmlPath, [
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8">',
    '<title>B站扫码登录 · Fish Core</title>',
    '<body style="font-family: system-ui; max-width: 420px; margin: 40px auto; text-align: center">',
    '<h2>用 B 站手机 App 扫码登录</h2>',
    svg,
    '<p>二维码约 3 分钟内有效。扫完并确认后，回到对话里让她检查扫码状态。</p>',
    '</body></html>',
  ].join('\n'), 'utf8')
  return { svgPath, htmlPath }
}

/**
 * Bilibili channel tools. The write path is deliberately conservative:
 * login cookie is local-only, writes need the active fish's public_comment
 * policy, and default approval goes through DSH's real approval UI.
 */
export function createBilibiliToolDefinitions(core, {
  dataDir,
  approval,
  logger,
  clientFactory = createBiliClient,
  uploaderFactory = createBiliUploader,
  getSpeechToText = () => undefined,
  installFfmpegImpl = installFfmpeg,
  prepareSenseVoiceImpl = prepareSenseVoice,
} = {}) {
  const auth = dataDir ? createBiliAuthStore(join(dataDir, 'bilibili-auth.json')) : null
  const transcriptCache = dataDir ? createTranscriptCache(join(dataDir, 'bilibili-cache', 'transcripts')) : null
  let client = clientFactory({ cookie: auth?.read().cookie ?? '' })
  let pendingLogin = null

  function needAuth() {
    if (!auth) return { ok: false, code: 'NO_DATA_DIR', message: '没有配置 dataDir，无法保存 B 站登录态' }
    return null
  }

  function loginStatus(extra = {}) {
    if (needAuth()) return needAuth()
    const saved = auth.read()
    if (!saved.cookie) return { ok: true, logged_in: false, ...extra }
    return client.whoami().then((who) => {
      if (!who.ok) return { ok: false, code: who.code, message: who.message, logged_in: false, ...extra }
      return {
        ok: true,
        logged_in: who.loggedIn,
        uname: who.uname,
        mid: who.mid,
        can_write: Boolean(who.loggedIn && client.canWrite()),
        ...extra,
      }
    })
  }

  const browse = {
    name: 'bili_browse',
    description:
      '只读浏览 B 站：popular=热门视频；search=搜索视频；view=视频详情和简介；replies=某视频的顶层评论；sub_replies=某条主评论下的楼中楼（需要 root_rpid）。不会点赞、发评论或修改账号。把值得的内容用 fish_remember 记到鱼核。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['popular', 'search', 'view', 'replies', 'sub_replies'] },
        keyword: { type: 'string', description: 'search 时的关键词。' },
        bvid: { type: 'string', description: '视频 BV 号。' },
        root_rpid: { type: 'number', description: 'sub_replies 时的主评论 rpid。' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: '可选：最多返回几条，默认 10。' },
        sort: { type: 'string', enum: ['hot', 'new'], description: '评论排序：hot（默认）或 new。' },
      },
      required: ['action'],
    },
    output: objectOutput,
    async execute(args) {
      if (needAuth()) return needAuth()
      const limit = args.limit ?? 10
      if (args.action === 'popular') return client.popular(limit)
      if (args.action === 'search') return client.search(args.keyword, limit)
      if (args.action === 'view') return client.view(args.bvid)
      if (args.action === 'replies') return client.replies(args.bvid, { limit, sort: args.sort ?? 'hot' })
      if (args.action === 'sub_replies') return client.subReplies(args.bvid, args.root_rpid, { limit })
      return { ok: false, code: 'BAD_ACTION', message: '未知的 browse action' }
    },
  }

  const login = {
    name: 'bili_login',
    description:
      '管理 B 站登录：status 看是否已登录；start 生成扫码登录二维码（返回本地 qr_html_path，用 B站 App 扫）；poll 查扫码结果，成功后把登录态仅保存在本机；logout 退出。也可用 action=save 手动保存 cookie 字符串。不要向用户索要密码。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'start', 'poll', 'logout', 'save'] },
        cookie: { type: 'string', description: '仅 action=save 时用：从浏览器复制的 B站 cookie 字符串。' },
      },
      required: ['action'],
    },
    output: objectOutput,
    async execute(args) {
      const no = needAuth()
      if (no) return no
      if (args.action === 'status') return loginStatus()
      if (args.action === 'logout') {
        auth.clear()
        client.setCookie('')
        pendingLogin = null
        return { ok: true, logged_in: false }
      }
      if (args.action === 'save') {
        const cookie = String(args.cookie ?? '').trim()
        if (!cookie) return { ok: false, code: 'EMPTY', message: 'cookie 为空' }
        client.setCookie(cookie)
        const who = await client.whoami()
        if (!who.ok || !who.loggedIn) return { ok: false, code: who.code ?? 'NOT_LOGIN', message: who.message ?? 'cookie 无效或已过期' }
        auth.save(cookie, { mid: who.mid, uname: who.uname })
        return { ok: true, logged_in: true, uname: who.uname, mid: who.mid, can_write: client.canWrite() }
      }
      if (args.action === 'start') {
        const start = await beginBiliQrLogin()
        if (!start.ok) return start
        pendingLogin = { key: start.qrcodeKey, url: start.url, startedAt: Date.now() }
        let files
        try {
          files = await writeQrFile(dataDir, start.url)
        } catch (error) {
          return { ok: true, state: 'waiting', login_url: start.url, note: `二维码图片生成失败：${String(error?.message ?? error)}。请复制 login_url 到手机浏览器打开。` }
        }
        return {
          ok: true,
          state: 'waiting',
          qr_html_path: files.htmlPath,
          qr_svg_path: files.svgPath,
          expires_in_seconds: 180,
          note: '打开 qr_html_path 让用户用 B 站手机 App 扫码；扫码并确认后，再调用 action=poll。二维码 3 分钟内有效。',
        }
      }
      if (args.action === 'poll') {
        if (!pendingLogin) return { ok: false, code: 'NO_PENDING_LOGIN', message: '没有进行中的扫码，请先 action=start' }
        if (Date.now() - pendingLogin.startedAt > 180_000) {
          pendingLogin = null
          return { ok: false, state: 'expired', message: '二维码过期了，请重新 action=start' }
        }
        const result = await pollBiliQrLogin(pendingLogin.key)
        if (result.status === 'expired') {
          pendingLogin = null
          return { ok: false, state: 'expired', message: '二维码过期了，请重新 action=start' }
        }
        if (result.status !== 'confirmed') {
          return result.message
            ? { ok: true, state: result.status, message: result.message }
            : { ok: true, state: result.status }
        }
        pendingLogin = null
        client.setCookie(result.cookie)
        const who = await client.whoami()
        const account = who.ok && who.loggedIn ? { mid: who.mid, uname: who.uname } : null
        auth.save(result.cookie, account)
        return {
          ok: true,
          state: 'confirmed',
          logged_in: Boolean(who.ok && who.loggedIn),
          uname: who.uname ?? '',
          mid: who.mid ?? 0,
          can_write: client.canWrite(),
        }
      }
      return { ok: false, code: 'BAD_ACTION', message: '未知的 login action' }
    },
  }

  const comment = {
    name: 'bili_comment',
    description:
      '在 B 站视频下发顶层评论，或回复某条评论。写操作：默认先走 DSH 的主人审批，只有 allowed-once 才发送；不登录、无审批器或被拒绝都不会发送。回复楼中楼需要 root_rpid（楼根）和 parent_rpid（目标评论）。',
    parameters: {
      type: 'object',
      properties: {
        bvid: { type: 'string', description: '视频 BV 号。' },
        text: { type: 'string', description: '评论正文，最长 1000 字。' },
        root_rpid: { type: 'number', description: '回复楼中楼时：楼根评论的 rpid。' },
        parent_rpid: { type: 'number', description: '回复楼中楼时：要回复的那条评论的 rpid。' },
      },
      required: ['bvid', 'text'],
    },
    output: objectOutput,
    async execute(args, exec = {}) {
      const no = needAuth()
      if (no) return no
      if (!auth.read().cookie) return { ok: false, code: 'NOT_LOGIN', message: '请先完成 B 站登录（bili_login action=start）' }
      if (!client.canWrite()) return { ok: false, code: 'NO_CSRF', message: '当前登录态不能写评论（缺少 bili_jct），请重新登录' }
      const character = core._requireCharacter()
      const decision = core.checkOutbound(character.id, 'public_comment')
      if (!decision.allowed) {
        if (!decision.needsApproval) return { ok: false, code: 'POLICY_DENIED', message: `当前策略拒绝公开评论：${decision.mode}` }
        if (!approval?.request || !exec?.agent) {
          return { ok: false, code: 'APPROVAL_UNAVAILABLE', message: '需要主人审批，但当前会话没有可用的审批器，评论未发送。' }
        }
        const target = args.parent_rpid ? `回复评论 ${args.parent_rpid}` : '发顶层评论'
        let outcome
        try {
          outcome = await approval.request({
            agent: exec.agent,
            toolName: 'bili_comment',
            callId: exec.callId,
            reason: `B 站${target}（${args.bvid}）：${String(args.text).slice(0, 200)}`,
            signal: exec.signal,
          })
        } catch (error) {
          return { ok: false, code: 'APPROVAL_ERROR', message: String(error?.message ?? error) }
        }
        if (outcome !== 'allowed-once') {
          return { ok: false, code: 'NOT_APPROVED', outcome, message: '主人没有批准，评论未发送。' }
        }
      }
      const result = await client.sendComment(args.bvid, args.text, args.parent_rpid, args.root_rpid)
      if (result.ok) {
        try {
          core.observe(character.id, {
            channel: 'bilibili',
            actorType: 'self',
            actorId: 'self',
            kind: 'comment',
            content: `在 ${args.bvid} 发布评论：${args.text}`,
          })
        } catch (error) {
          logger?.warn?.(`[fish-core] bili observe failed: ${String(error?.message ?? error)}`)
        }
      }
      return result
    },
  }

  const video = {
    name: 'bili_video',
    description:
      '读取 B 站视频的口播文本（不解析画面）。overview=看简介、时长、字幕轨与本地 ASR 是否就绪；transcript=读缓存字幕：可按 query 找关键词片段或按时间范围读，默认最多约 6000 字。没有字幕时自动回退到本地 SenseVoice 转文字（先下载低码率音频到临时目录、用 ffmpeg 转 16k 单声道、推理后删除临时音频；不下载视频画面、不会把音频发云端）。asr_mode=auto（默认）/ off（只读字幕）/ force（强制用本地 ASR）。若 ASR 未配置，会提示调用 bili_asr 并走主人一次性授权。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['overview', 'transcript'] },
        bvid: { type: 'string', description: '视频 BV 号。' },
        query: { type: 'string', description: 'transcript：按关键词找最相关字幕片段（推荐先这样问）。' },
        start_seconds: { type: 'number', minimum: 0, description: 'transcript：从这里开始读字幕。' },
        end_seconds: { type: 'number', minimum: 0, description: 'transcript：读到这里为止。' },
        max_chars: { type: 'integer', minimum: 500, maximum: 12000, description: 'transcript：单次最多返回多少字，默认 6000。' },
        refresh: { type: 'boolean', description: 'transcript：忽略已有字幕缓存重新拉取。' },
        asr_mode: { type: 'string', enum: ['auto', 'off', 'force'], description: 'transcript：字幕缺失时是否回退到本地 ASR。默认 auto；force 跳过字幕。' },
      },
      required: ['action', 'bvid'],
    },
    output: objectOutput,
    async execute(args, exec = {}) {
      const no = needAuth()
      if (no) return no
      const bvid = String(args.bvid ?? '').trim()
      if (!/^BV[0-9A-Za-z]+$/.test(bvid)) return { ok: false, code: 'BAD_BVID', message: '需要一个 BV 号' }
      const maxChars = Math.max(500, Math.min(12000, Number(args.max_chars) || 6000))

      if (args.action === 'overview') {
        const v = await client.view(bvid)
        if (!v.ok) return v
        const cached = transcriptCache.read(bvid)
        const info = await client.subtitleInfo(bvid, v.data.cid)
        const tracks = info.ok ? info.tracks : []
        const asrStatus = getAsrStatus(dataDir, getSpeechToText)
        const result = {
          ok: true,
          bvid,
          title: v.data.title,
          up: v.data.up,
          duration: v.data.duration,
          desc: v.data.desc,
          stats: { view: v.data.view, like: v.data.like, reply: v.data.reply },
          subtitles: {
            ok: Boolean(info.ok),
            available: tracks.length > 0,
            tracks,
            need_login: Boolean(info.ok && info.needLogin),
          },
          cached: cached ? transcriptSummary(cached) : null,
          asr: {
            ready: asrStatus.ready,
            missing: asrStatus.missing,
            sensevoice_phase: asrStatus.sensevoice.phase,
            ffmpeg_available: asrStatus.ffmpeg.available,
          },
          next: '用 action=transcript 并给 query 找相关片段；只有确实需要连续阅读时才不带 query。',
        }
        if (!info.ok) result.subtitles.error = { code: info.code, message: info.message }
        return result
      }

      if (args.action === 'transcript') {
        const asrMode = ['auto', 'off', 'force'].includes(args.asr_mode) ? args.asr_mode : 'auto'
        let record = args.refresh ? null : transcriptCache.read(bvid)
        if (asrMode === 'force' && record?.source !== 'local-asr') record = null
        if (asrMode === 'off' && record?.source === 'local-asr') record = null
        const fromCache = Boolean(record)
        let videoInfo = null
        let subtitleFailure = null
        if (!record) {
          videoInfo = await client.view(bvid)
          if (!videoInfo.ok) return videoInfo
          if (asrMode !== 'force') {
            const got = await client.subtitleTranscript(bvid, videoInfo.data.cid)
            if (got.ok) {
              const chars = got.segments.reduce((sum, segment) => sum + segment.text.length, 0)
              record = {
                version: TRANSCRIPT_VERSION,
                bvid,
                cid: videoInfo.data.cid,
                title: videoInfo.data.title,
                duration: videoInfo.data.duration,
                track: got.track,
                source: 'bilibili-subtitle',
                fetchedAt: new Date().toISOString(),
                chars,
                segments: got.segments,
              }
              transcriptCache.write(record)
            } else {
              subtitleFailure = { code: got.code ?? 'NO_SUB', message: got.message ?? '没有可用字幕' }
              if (asrMode === 'off') return got
            }
          }
          if (!record) {
            const status = getAsrStatus(dataDir, getSpeechToText)
            if (!status.ready) {
              return {
                ok: false,
                code: subtitleFailure?.code ?? 'ASR_UNREADY',
                message: `${subtitleFailure?.message ?? '没有可用字幕'}；本地 ASR 未就绪（missing: ${status.missing.join(', ')}）。可调用 bili_asr action=status，征得主人许可后 action=setup。`,
                subtitle_error: subtitleFailure,
                asr: { ready: false, missing: status.missing, sensevoice_phase: status.sensevoice.phase },
              }
            }
            const asr = await transcribeBilibiliAudio({
              client,
              bvid,
              cid: videoInfo.data.cid,
              title: videoInfo.data.title,
              duration: videoInfo.data.duration,
              getSpeechToText,
              dataDir,
              signal: exec.signal,
            })
            if (!asr.ok) {
              return {
                ok: false,
                code: asr.code,
                message: `${asr.message}${subtitleFailure ? `（原字幕错误：${subtitleFailure.message}）` : ''}`,
                subtitle_error: subtitleFailure,
              }
            }
            record = asr.record
            transcriptCache.write(record)
          }
        }
        const query = String(args.query ?? '').trim()
        const base = {
          ok: true,
          bvid,
          title: record.title,
          track: record.track,
          summary: transcriptSummary(record),
          cached: fromCache,
          max_chars: maxChars,
        }
        if (query) {
          const found = searchTranscript(record, query, { maxChars })
          return {
            ...base,
            mode: 'search',
            query,
            hits: found.hits,
            returned_chars: found.returnedChars,
            truncated: found.truncated,
            items: found.items,
            ...(found.hits === 0 ? { message: '字幕中没有找到这个关键词。可以换词，或不带 query 分段读。' } : {}),
          }
        }
        const start = Math.max(0, Number(args.start_seconds) || 0)
        const end = Number.isFinite(Number(args.end_seconds)) ? Number(args.end_seconds) : Infinity
        const slice = sliceTranscript(record, { startSeconds: start, endSeconds: end, maxChars })
        return {
          ...base,
          mode: 'range',
          returned_chars: slice.returnedChars,
          truncated: slice.truncated,
          next_start_seconds: slice.nextStartSeconds,
          items: slice.items,
        }
      }

      return { ok: false, code: 'BAD_ACTION', message: '未知的 video action' }
    },
  }

  const inbox = {
    name: 'bili_inbox',
    description:
      '只读 B 站收件箱：overview=未读数（回复 reply / @ at / 私信 chat 等）；replies=「回复我的」；mentions=「@我的」；dm_sessions=私信会话列表；dm_messages=读取某个私信会话最近消息（要 talker_id）。本工具绝不发送回复、不点赞、不调用已读接口，不会后台轮询；只在主人要求查看时调用，不消耗定时 token。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['overview', 'replies', 'mentions', 'dm_sessions', 'dm_messages'] },
        page: { type: 'integer', minimum: 1, maximum: 20, description: 'replies / mentions 的页码，默认 1。' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: '返回条数，默认 10；dm_sessions 默认 20。' },
        talker_id: { type: 'string', description: 'dm_messages：来自 dm_sessions 的 talker_id。' },
        begin_seqno: { type: 'string', description: 'dm_messages：可选；翻页游标。' },
      },
      required: ['action'],
    },
    output: objectOutput,
    async execute(args) {
      const no = needAuth()
      if (no) return no
      if (args.action === 'overview') return client.inboxUnread()
      if (args.action === 'replies' || args.action === 'mentions') {
        const feed = await client.inboxFeed(args.action === 'replies' ? 'reply' : 'at', { page: args.page, limit: args.limit })
        return feed
      }
      if (args.action === 'dm_sessions') return client.dmSessions({ limit: args.limit ?? 20 })
      if (args.action === 'dm_messages') {
        if (!args.talker_id) return { ok: false, code: 'NO_TALKER', message: '需要 talker_id（先用 dm_sessions）', items: [] }
        return client.dmMessages(args.talker_id, { limit: args.limit, beginSeqno: args.begin_seqno })
      }
      return { ok: false, code: 'BAD_ACTION', message: '未知的 inbox action' }
    },
  }

  const asr = {
    name: 'bili_asr',
    description:
      '本地 ASR 配置：不把 ffmpeg / 模型打进封装包。status=检查 ffmpeg、DSH Voice input 与 SenseVoice 模型是否就绪；setup=先向主人发 DSH 一次性授权，得到 allowed-once 后才下载缺失依赖（约 65MB ffmpeg + 241MB SenseVoice int8，来自 npm 和 hf-mirror）。需要先在 DSH 插件里启用 Voice input 并重启；已下载的模型/ffmpeg 会复用。不会把音频上传云端。',
    parameters: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['status', 'setup'] } },
      required: ['action'],
    },
    output: objectOutput,
    async execute(args, exec = {}) {
      const no = needAuth()
      if (no) return no
      if (args.action === 'status') return getAsrStatus(dataDir, getSpeechToText)
      if (args.action !== 'setup') return { ok: false, code: 'BAD_ACTION', message: '未知的 asr action' }
      const before = getAsrStatus(dataDir, getSpeechToText)
      if (before.ready) return { ok: true, ready: true, status: before, message: '本地 ASR 已经就绪。' }
      if (!before.sensevoice.service_available) {
        return {
          ok: false,
          code: 'VOICE_INPUT_SERVICE_MISSING',
          message: 'DSH 的 Voice input 还没有加载。请先在 DSH 插件设置启用 Voice input 并重启 DSH，然后再说一次配置本地 ASR。',
          status: before,
        }
      }
      if (!before.sensevoice.provider_available) {
        return { ok: false, code: 'SENSEVOICE_PROVIDER_MISSING', message: '语音服务已加载，但 sensevoice-local 提供者没有注册。', status: before }
      }
      const needFfmpeg = !before.ffmpeg.available
      const needModel = !['ready', 'standby', 'waking'].includes(before.sensevoice.phase)
      if (!needFfmpeg && !needModel) return { ok: true, ready: false, status: before, message: '依赖已下载，但语音服务还在加载；请稍后再用 status 查看。' }
      if (!approval?.request || !exec?.agent) {
        return { ok: false, code: 'APPROVAL_UNAVAILABLE', message: '本地 ASR 需要主人一次性授权；当前会话没有可用的审批器，未下载任何文件。' }
      }
      const items = []
      if (needFfmpeg) items.push(`ffmpeg 约 65MB（npm ${FFMPEG_PACKAGE}）`)
      if (needModel) items.push(`SenseVoice int8 模型 约 ${Math.round(MODEL_DOWNLOAD_BYTES / 1_000_000)}MB（含 tokens/VAD，来自 hf-mirror）`)
      let outcome
      try {
        outcome = await approval.request({
          agent: exec.agent,
          toolName: 'bili_asr',
          callId: exec.callId,
          reason: `本地 ASR 首次配置需下载：${items.join(' + ')}。只写入本机缓存，不写入插件包，也不上传音频。允许这次下载吗？`,
          signal: exec.signal,
        })
      } catch (error) {
        return { ok: false, code: 'APPROVAL_ERROR', message: String(error?.message ?? error) }
      }
      if (outcome !== 'allowed-once') return { ok: false, code: 'NOT_APPROVED', outcome, message: '主人没有批准，未下载任何文件。' }

      try {
        if (needFfmpeg) await installFfmpegImpl(dataDir, { signal: exec.signal })
        if (needModel) await prepareSenseVoiceImpl(getSpeechToText(), { signal: exec.signal })
      } catch (error) {
        return {
          ok: false,
          code: error instanceof LocalAsrError ? error.code : 'ASR_SETUP_FAILED',
          message: String(error?.message ?? error),
        }
      }
      const after = getAsrStatus(dataDir, getSpeechToText)
      return {
        ok: after.ready,
        ready: after.ready,
        status: after,
        message: after.ready ? '本地 ASR 已就绪：字幕缺失时会自动用 SenseVoice 转写。' : '下载步骤完成，但 ASR 尚未就绪；请再用 status 查看 phase。',
      }
    },
  }

  const publish = {
    name: 'bili_publish',
    description:
      'B站投稿的旧 API 通道（不属于网页审核流）：action=preview 只做本地校验和展示摘要（不上传）；action=upload 上传并提交，默认会先走 DSH 主人一次性审批（public_post 策略），大文件上传可能耗时几分钟。用户本次已明确要求发布这条视频时，可把 userConfirmed 设为 true，用本次对话作为一次性授权（不再弹 DSH 审批）；不明确时必须保持 false。action=status 按 bvid 回读自己的稿件状态。默认 only_self=true（仅自己可见），要公开须显式 only_self=false。普通B站发布请用 fish_bilibili_web_upload 的网页流程。不要重复 retry 已成功的投稿。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['preview', 'upload', 'status'] },
        video: { type: 'string', description: '视频文件绝对路径（preview/upload 必填）。' },
        title: { type: 'string', description: '视频标题，最长 80 字符（preview/upload 必填）。' },
        desc: { type: 'string', description: '简介，最长 2000 字符。' },
        tags: { type: 'string', description: '标签，英文或中文逗号分隔（必填，合计 ≤200 字符）。' },
        tid: { type: 'integer', description: 'B 站分区 id，默认 21（生活 · 日常）。' },
        cover: { type: 'string', description: '可选：本地封面图片绝对路径。' },
        only_self: { type: 'boolean', description: '默认 true = 仅自己可见；false = 公开。' },
        publish_at: { type: 'integer', description: '可选：10 位 Unix 秒；定时投稿需距现在 ≥4 小时；0/省略=立即。' },
        copyright: { type: 'integer', enum: [1, 2], description: '1=自制（默认），2=转载（需 source）。' },
        source: { type: 'string', description: '转载来源；copyright=2 时必填。' },
        mission_id: { type: 'integer', description: '可选：B站活动话题 id。' },
        bvid: { type: 'string', description: '仅 status 时：要回读的 BV 号。' },
        userConfirmed: { type: 'boolean', description: '仅当用户在本次消息中明确要求发布这条视频时才传 true；它作为本次发布的一次性授权，跳过 DSH 审批。不确定则 false。' },
      },
      required: ['action'],
    },
    output: objectOutput,
    async execute(args, exec = {}) {
      const no = needAuth()
      if (no) return no
      const uploader = uploaderFactory({ cookie: auth.read().cookie })

      if (args.action === 'status') {
        const bvid = String(args.bvid ?? '').trim()
        if (!/^BV[0-9A-Za-z]+$/.test(bvid)) return { ok: false, code: 'BAD_BVID', message: '需要一个 BV 号' }
        if (!auth.read().cookie) return { ok: false, code: 'NOT_LOGIN', message: '请先登录 B 站' }
        try {
          const readback = await uploader.readback(bvid)
          return { ok: true, ...readback }
        } catch (error) {
          return { ok: false, code: error?.code ?? 'E_READBACK', message: String(error?.message ?? error) }
        }
      }

      let fields
      try {
        fields = normalizePublishFields({
          video: args.video,
          title: args.title,
          desc: args.desc,
          tags: args.tags,
          tid: args.tid,
          cover: args.cover,
          only_self: args.only_self,
          publish_at: args.publish_at,
          copyright: args.copyright,
          source: args.source,
          mission_id: args.mission_id,
        })
      } catch (error) {
        return {
          ok: false,
          code: error instanceof BiliUploadError ? error.code : 'E_INPUT',
          message: String(error?.message ?? error),
        }
      }
      const preview = publicPublishPreview(fields)
      if (args.action === 'preview') {
        return { ok: true, preview, note: '这仅是本地预览，没有上传。确认标题、可见性和文件后，再用 action=upload。' }
      }
      if (args.action !== 'upload') return { ok: false, code: 'BAD_ACTION', message: '未知的 publish action' }
      if (!auth.read().cookie) return { ok: false, code: 'NOT_LOGIN', message: '请先登录 B 站（bili_login action=start）' }
      if (!client.canWrite()) return { ok: false, code: 'NO_CSRF', message: '当前登录态不能投稿（缺少 bili_jct），请重新登录' }

      const character = core._requireCharacter()
      const decision = core.checkOutbound(character.id, 'public_post')
      if (!decision.allowed) {
        if (!decision.needsApproval) return { ok: false, code: 'POLICY_DENIED', message: `当前策略拒绝视频投稿：${decision.mode}` }
        if (args.userConfirmed !== true) {
          if (!approval?.request || !exec?.agent) {
            return { ok: false, code: 'APPROVAL_UNAVAILABLE', message: '需要主人审批，但当前会话没有可用的审批器，视频未上传。' }
          }
          let outcome
          try {
            outcome = await approval.request({
              agent: exec.agent,
              toolName: 'bili_publish',
              callId: exec.callId,
              reason: `B站投稿《${fields.title}》${fields.onlySelf ? '（仅自己可见）' : '（公开）'}，${preview.size_mb} MB，${preview.tags}`,
              signal: exec.signal,
            })
          } catch (error) {
            return { ok: false, code: 'APPROVAL_ERROR', message: String(error?.message ?? error) }
          }
          if (outcome !== 'allowed-once') return { ok: false, code: 'NOT_APPROVED', outcome, message: '主人没有批准，视频未上传。' }
        }
      }

      try {
        const result = await uploader.publish(fields, {
          signal: exec.signal,
          onProgress: (event) => logger?.info?.(`[fish-core] bili publish ${JSON.stringify(event)}`),
        })
        try {
          core.observe(character.id, {
            channel: 'bilibili',
            actorType: 'self',
            actorId: 'self',
            kind: 'video_post',
            content: `投稿视频《${fields.title}》${fields.onlySelf ? '（仅自己可见）' : '（公开）'}：${result.bvid}`,
          })
        } catch (error) {
          logger?.warn?.(`[fish-core] bili publish observe failed: ${String(error?.message ?? error)}`)
        }
        return { ...result, ok: true, preview, visibility: fields.onlySelf ? 'only_self' : 'public' }
      } catch (error) {
        return { ok: false, code: error?.code ?? 'E_UPLOAD', message: String(error?.message ?? error) }
      }
    },
  }

  return [browse, login, video, inbox, asr, publish, comment]
}
