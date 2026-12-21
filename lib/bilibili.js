/**
 * Bilibili channel client for Fish Core.
 *
 * Minimal, dependency-free adaptation of the public Bilibili web APIs.
 * Protocol details were cross-checked against dsh-fish (MIT) on 2026-12-20.
 * This client only talks to api.bilibili.com and never sends cookies elsewhere.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const API = 'https://api.bilibili.com'
const VC_API = 'https://api.vc.bilibili.com'
const PASSPORT = 'https://passport.bilibili.com'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MIXIN = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61,
  26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
  20, 34, 44, 52,
]
const WANT_COOKIES = ['SESSDATA', 'bili_jct', 'buvid3', 'DedeUserID', 'DedeUserID__ckMd5', 'sid']
const RISK_CODES = new Set([-352, -412, -509])

function cookieValue(cookie, name) {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(String(cookie ?? ''))
  return m ? m[1] : ''
}

export function normalizeBiliCookie(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  if (!text.includes('\t')) return text
  // Netscape cookies.txt: only accept Bilibili's own domains.
  const pairs = []
  for (const line of text.split(/\r?\n/)) {
    const clean = line.trim().startsWith('#HttpOnly_') ? line.trim().slice(11) : line.trim()
    if (!clean || clean.startsWith('#')) continue
    const cols = clean.split('\t')
    const host = String(cols[0] ?? '').trim().toLowerCase().replace(/^\.+/, '')
    if (host === 'bilibili.com' || host.endsWith('.bilibili.com')) pairs.push(`${cols[5]}=${cols[6]}`)
  }
  return pairs.join('; ')
}

export function mixinKey(imgKey, subKey) {
  const source = String(imgKey ?? '') + String(subKey ?? '')
  let out = ''
  for (const i of MIXIN) out += source[i] ?? ''
  return out.slice(0, 32)
}

export function signQuery(params, key, wts = Math.floor(Date.now() / 1000)) {
  const all = { ...params, wts }
  const query = Object.keys(all).sort().map((k) => {
    const v = String(all[k] ?? '').replace(/[!'()*]/g, '')
    return `${encodeURIComponent(k)}=${encodeURIComponent(v)}`
  }).join('&')
  return `${query}&w_rid=${createHash('md5').update(query + key).digest('hex')}`
}

const stripHtml = (value) => String(value ?? '')
  .replace(/<[^>]*>/g, '')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'")

export function mapVideo(v = {}) {
  const stat = v.stat ?? {}
  const owner = v.owner ?? {}
  const bvid = String(v.bvid ?? '')
  return {
    bvid,
    aid: Number(v.aid) || 0,
    title: stripHtml(v.title).trim(),
    up: String(owner.name ?? v.author ?? '').trim(),
    mid: Number(owner.mid ?? v.mid) || 0,
    duration: Number(v.duration) || 0,
    view: Number(stat.view ?? v.play) || 0,
    like: Number(stat.like ?? v.like) || 0,
    reply: Number(stat.reply ?? v.video_review) || 0,
    danmaku: Number(stat.danmaku ?? v.danmaku) || 0,
    tname: String(v.tname ?? '').trim(),
    url: bvid ? `https://www.bilibili.com/video/${bvid}` : '',
  }
}

function mapReply(x = {}) {
  return {
    rpid: Number(x.rpid) || 0,
    mid: Number(x.mid) || 0,
    user: String(x.member?.uname ?? ''),
    text: String(x.content?.message ?? ''),
    like: Number(x.like) || 0,
    replyCount: Number(x.rcount) || 0,
    ctime: Number(x.ctime) || 0,
  }
}

function shortText(value, max = 500) {
  const text = String(value ?? '').replace(/\u0000/g, '').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

export function mapMsgfeedItem(entry = {}, kind = 'reply') {
  const item = entry.item ?? {}
  const uri = String(item.uri ?? '')
  const bvid = (/\/video\/(BV[0-9A-Za-z]+)/.exec(uri) ?? [])[1] ?? ''
  const time = Number(entry.reply_time ?? entry.at_time) || 0
  return {
    id: String(entry.id ?? ''),
    kind,
    time,
    time_iso: time ? new Date(time * 1000).toISOString() : '',
    user: {
      mid: Number(entry.user?.mid) || 0,
      nickname: String(entry.user?.nickname ?? ''),
    },
    action: String(item.type ?? ''),
    business: String(item.business ?? ''),
    comment: shortText(item.source_content, 500),
    target: shortText(item.target_reply_content ?? '', 300),
    title: shortText(item.title, 200),
    bvid,
    aid: Number(item.subject_id) || 0,
    root_id: String(item.root_id ?? ''),
    source_id: String(item.source_id ?? ''),
    target_id: String(item.target_id ?? ''),
    group_count: Number(entry.counts) || 0,
    is_multi: Boolean(entry.is_multi),
    uri,
  }
}

function dmText(message = {}) {
  let body
  try { body = JSON.parse(String(message.content ?? '{}')) } catch { body = null }
  const type = Number(message.msg_type) || 0
  if (body && typeof body.content === 'string') return shortText(body.content, 500)
  if (body && typeof body.text === 'string') return shortText(body.text, 500)
  if (body && typeof body.title === 'string') return shortText(body.title, 500)
  if (type === 2) return '[图片]'
  if (body && typeof body.cover === 'string') return '[分享]'
  return `[消息类型 ${type}]`
}

export function mapDmSession(session = {}) {
  const last = session.last_msg ?? {}
  const lastTime = Number(last.timestamp) || 0
  return {
    talker_id: String(session.talker_id ?? ''),
    session_type: Number(session.session_type) || 1,
    name: String(session.account_info?.name ?? session.group_name ?? ''),
    group_name: String(session.group_name ?? ''),
    unread_count: Number(session.unread_count) || 0,
    last_time: lastTime,
    last_time_iso: lastTime ? new Date(lastTime * 1000).toISOString() : '',
    last_msg_type: Number(last.msg_type) || 0,
    last_text: dmText(last),
    is_follow: Number(session.is_follow) || 0,
  }
}

export function mapDmMessage(message = {}, selfMid = 0) {
  const time = Number(message.timestamp) || 0
  return {
    seqno: String(message.msg_seqno ?? ''),
    sender_uid: String(message.sender_uid ?? ''),
    from_me: Boolean(selfMid) && Number(message.sender_uid) === Number(selfMid),
    time,
    time_iso: time ? new Date(time * 1000).toISOString() : '',
    msg_type: Number(message.msg_type) || 0,
    text: dmText(message),
  }
}

const SUB_LAN_ORDER = ['zh-CN', 'zh-Hans', 'zh', 'zh-TW', 'ai-zh', 'en', 'en-US', 'ai-en', 'ai-ja', 'ja']

function subtitleUrl(raw) {
  let url = String(raw ?? '').trim()
  if (url.startsWith('//')) url = `https:${url}`
  if (url.startsWith('http://')) url = `https://${url.slice(7)}`
  try {
    const u = new URL(url)
    const host = u.hostname.toLowerCase()
    const ok = u.protocol === 'https:' && ['hdslb.com', 'biliapi.net', 'bilibili.com'].some((d) => host === d || host.endsWith(`.${d}`))
    return ok ? u.href : ''
  } catch {
    return ''
  }
}

function publicTrack(track) {
  return { lan: track.lan, lanDoc: track.lanDoc, ai: track.ai }
}

export function createBiliClient({
  cookie = '',
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  minIntervalMs = 800,
  timeoutMs = 15_000,
} = {}) {
  let jar = normalizeBiliCookie(cookie)
  let buvid = ''
  let wbiKey = ''
  let wbiAt = 0
  let lastAt = 0
  let chain = Promise.resolve()

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const has = (name) => Boolean(cookieValue(jar, name))

  function schedule(fn) {
    const run = chain.then(async () => {
      const wait = minIntervalMs - (now() - lastAt)
      if (wait > 0) await sleep(wait)
      lastAt = now()
      return fn()
    })
    chain = run.catch(() => {})
    return run
  }

  function cookieHeader() {
    const parts = []
    if (jar) parts.push(jar)
    if (!has('buvid3') && buvid) parts.push(buvid)
    return parts.join('; ')
  }

  async function ensureBuvid() {
    if (has('buvid3') || buvid) return
    try {
      const res = await fetchImpl(`${API}/x/frontend/finger/spi`, {
        headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      const j = await res.json()
      if (j?.data?.b_3) buvid = `buvid3=${j.data.b_3}${j.data.b_4 ? `; buvid4=${j.data.b_4}` : ''}`
    } catch {
      // Anonymous browsing still works without a buvid in most cases.
    }
  }

  async function readJson(path, params = {}, { signed = false, referer } = {}) {
    let url = `${API}${path}`
    if (signed) {
      if (!wbiKey || now() - wbiAt > 6 * 3600_000) {
        const nav = await readJson('/x/web-interface/nav')
        const img = String(nav.data?.wbi_img?.img_url ?? '').split('/').pop().split('.')[0]
        const sub = String(nav.data?.wbi_img?.sub_url ?? '').split('/').pop().split('.')[0]
        if (!img || !sub) return { ok: false, code: 'NO_WBI', message: '拿不到 B 站签名密钥', data: null }
        wbiKey = mixinKey(img, sub)
        wbiAt = now()
      }
      url += `?${signQuery(params, wbiKey, Math.floor(now() / 1000))}`
    } else {
      const q = Object.keys(params)
        .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
        .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(params[k]))}`)
        .join('&')
      if (q) url += `?${q}`
    }
    await ensureBuvid()
    try {
      const res = await schedule(() => fetchImpl(url, {
        headers: {
          'user-agent': UA,
          referer: referer ?? 'https://www.bilibili.com/',
          accept: 'application/json, text/plain, */*',
          'accept-language': 'zh-CN,zh;q=0.9',
          ...(cookieHeader() ? { cookie: cookieHeader() } : {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      }))
      let j
      try {
        j = await res.json()
      } catch {
        return { ok: false, code: 'BAD_JSON', message: `B 站返回了非 JSON（HTTP ${res.status}）`, data: null }
      }
      if (j?.code !== 0) {
        return {
          ok: false,
          code: j?.code ?? 'ERROR',
          message: String(j?.message ?? 'B 站接口错误').slice(0, 200),
          data: j?.data ?? null,
          rateLimited: RISK_CODES.has(j?.code),
        }
      }
      return { ok: true, code: 0, data: j?.data ?? null }
    } catch (error) {
      return { ok: false, code: 'NETWORK', message: String(error?.message ?? error).slice(0, 200), data: null }
    }
  }

  async function readJsonRetryWbi(path, params, opts) {
    const first = await readJson(path, params, opts)
    if (!first.ok && first.rateLimited) {
      wbiKey = ''
      return readJson(path, params, opts)
    }
    return first
  }

  async function postForm(path, form = {}) {
    if (!jar) return { ok: false, code: 'NOT_LOGIN', message: '还没有登录 B 站', data: null }
    const csrf = cookieValue(jar, 'bili_jct')
    if (!csrf) return { ok: false, code: 'NO_CSRF', message: 'cookie 里没有 bili_jct，不能写入', data: null }
    try {
      const body = new URLSearchParams({ ...form, csrf, csrf_token: csrf }).toString()
      const res = await schedule(() => fetchImpl(`${API}${path}`, {
        method: 'POST',
        headers: {
          'user-agent': UA,
          referer: 'https://www.bilibili.com/',
          accept: 'application/json, text/plain, */*',
          'content-type': 'application/x-www-form-urlencoded',
          'accept-language': 'zh-CN,zh;q=0.9',
          ...(cookieHeader() ? { cookie: cookieHeader() } : {}),
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      }))
      let j
      try {
        j = await res.json()
      } catch {
        return { ok: false, code: 'BAD_JSON', message: `B 站返回了非 JSON（HTTP ${res.status}）`, data: null }
      }
      if (j?.code !== 0) {
        return { ok: false, code: j?.code ?? 'ERROR', message: String(j?.message ?? 'B 站接口错误').slice(0, 200), data: null }
      }
      return { ok: true, code: 0, data: j?.data ?? null }
    } catch (error) {
      return { ok: false, code: 'NETWORK', message: String(error?.message ?? error).slice(0, 200), data: null }
    }
  }

  async function whoami() {
    const r = await readJson('/x/web-interface/nav')
    if (!r.ok) return { ok: false, loggedIn: false, uname: '', mid: 0, code: r.code, message: r.message }
    return {
      ok: true,
      loggedIn: Boolean(r.data?.isLogin),
      uname: String(r.data?.uname ?? ''),
      mid: Number(r.data?.mid) || 0,
    }
  }

  async function popular(limit = 10) {
    const r = await readJson('/x/web-interface/popular', { ps: Math.max(1, Math.min(20, Number(limit) || 10)), pn: 1 })
    return r.ok ? { ok: true, items: (r.data?.list ?? []).map(mapVideo) } : { ...r, items: [] }
  }

  async function search(keyword, limit = 10) {
    const kw = String(keyword ?? '').trim().slice(0, 40)
    if (!kw) return { ok: false, code: 'EMPTY', message: '关键词不能为空', items: [] }
    const r = await readJsonRetryWbi('/x/web-interface/search/type', {
      search_type: 'video', keyword: kw, page: 1, page_size: Math.max(1, Math.min(20, Number(limit) || 10)),
    }, { signed: true, referer: `https://search.bilibili.com/all?keyword=${encodeURIComponent(kw)}` })
    if (!r.ok) return { ...r, items: [] }
    return { ok: true, items: (r.data?.result ?? []).map(mapVideo) }
  }

  async function view(bvid) {
    const id = String(bvid ?? '').trim()
    if (!/^BV[0-9A-Za-z]+$/.test(id)) return { ok: false, code: 'BAD_BVID', message: '需要一个 BV 号' }
    const r = await readJson('/x/web-interface/view', { bvid: id })
    if (!r.ok) return { ok: false, code: r.code, message: r.message }
    const d = r.data ?? {}
    return {
      ok: true,
      data: {
        ...mapVideo(d),
        desc: String(d.desc ?? ''),
        pubdate: Number(d.pubdate) || 0,
        cid: Number(d.pages?.[0]?.cid) || 0,
        replyCount: Number(d.stat?.reply) || 0,
      },
    }
  }

  async function replies(bvid, { limit = 10, sort = 'hot' } = {}) {
    const v = await view(bvid)
    if (!v.ok) return { ...v, items: [] }
    const r = await readJson('/x/v2/reply', {
      type: 1, oid: v.data.aid, sort: sort === 'new' ? 1 : 2,
      ps: Math.max(1, Math.min(20, Number(limit) || 10)), pn: 1,
    }, { referer: v.data.url })
    if (!r.ok) return { ...r, items: [] }
    return { ok: true, total: Number(r.data?.page?.count) || 0, items: (r.data?.replies ?? []).map(mapReply) }
  }

  async function subReplies(bvid, rootRpid, { limit = 10 } = {}) {
    const v = await view(bvid)
    if (!v.ok) return { ...v, items: [] }
    const root = Number(rootRpid) || 0
    if (!root) return { ok: false, code: 'BAD_ROOT', message: '需要主评论的 rpid', items: [] }
    const r = await readJson('/x/v2/reply/reply', {
      type: 1, oid: v.data.aid, root, ps: Math.max(1, Math.min(20, Number(limit) || 10)), pn: 1,
    }, { referer: v.data.url })
    if (!r.ok) return { ...r, items: [] }
    return { ok: true, total: Number(r.data?.page?.count) || 0, items: (r.data?.replies ?? []).map(mapReply) }
  }

  async function sendComment(bvid, message, parentRpid, rootRpid) {
    const msg = String(message ?? '').trim()
    if (!msg) return { ok: false, code: 'EMPTY', message: '评论不能为空' }
    if (msg.length > 1000) return { ok: false, code: 'TOO_LONG', message: '评论不能超过 1000 字' }
    const v = await view(bvid)
    if (!v.ok) return v
    const form = { oid: v.data.aid, type: 1, message: msg, plat: 1 }
    if (parentRpid) {
      const root = Number(rootRpid ?? parentRpid) || Number(parentRpid)
      form.root = root
      form.parent = Number(parentRpid)
    }
    const r = await postForm('/x/v2/reply/add', form)
    return r.ok ? { ok: true, rpid: Number(r.data?.rpid) || 0 } : r
  }

  function subtitleTracksFrom(data) {
    const raw = Array.isArray(data?.subtitle?.subtitles) ? data.subtitle.subtitles : []
    const rank = (t) => {
      const i = SUB_LAN_ORDER.indexOf(t.lan)
      return i < 0 ? SUB_LAN_ORDER.length : i
    }
    return raw.map((s) => {
      const url = subtitleUrl(s?.subtitle_url || s?.subtitle_url_v2)
      if (!url) return null
      const lan = String(s.lan ?? '')
      return {
        lan,
        lanDoc: String(s.lan_doc ?? lan),
        ai: Number(s.ai_type) > 0 || lan.startsWith('ai-'),
        url,
      }
    }).filter(Boolean).sort((a, b) => rank(a) - rank(b))
  }

  async function loadSubtitleTracks(bvid, cid) {
    const page = `https://www.bilibili.com/video/${bvid}`
    let r = await readJsonRetryWbi('/x/player/wbi/v2', { bvid, cid }, { signed: true, referer: page })
    if (!r.ok) return { ok: false, code: r.code, message: r.message, tracks: [], needLogin: false }
    let tracks = subtitleTracksFrom(r.data)
    if (!tracks.length && jar) {
      // Same quirk as dsh-fish: the subtitle list is occasionally empty for a
      // valid key. Refresh the WBI key and ask once more.
      wbiKey = ''
      r = await readJsonRetryWbi('/x/player/wbi/v2', { bvid, cid }, { signed: true, referer: page })
      if (!r.ok) return { ok: false, code: r.code, message: r.message, tracks: [], needLogin: false }
      tracks = subtitleTracksFrom(r.data)
    }
    return { ok: true, tracks, needLogin: r.data?.need_login_subtitle === true }
  }

  async function subtitleInfo(bvid, cid) {
    const r = await loadSubtitleTracks(String(bvid ?? ''), Number(cid) || 0)
    if (!r.ok) return r
    return { ok: true, tracks: r.tracks.map(publicTrack), needLogin: r.needLogin }
  }

  async function subtitleTranscript(bvid, cid) {
    const id = String(bvid ?? '')
    const page = `https://www.bilibili.com/video/${id}`
    const info = await loadSubtitleTracks(id, Number(cid) || 0)
    if (!info.ok) return info
    if (!info.tracks.length) {
      return info.needLogin
        ? { ok: false, code: 'NEED_LOGIN', message: 'B 站要登录才给这条视频的字幕轨' }
        : { ok: false, code: 'NO_SUB', message: '这条视频没有 CC / AI 字幕' }
    }
    for (const track of info.tracks.slice(0, 2)) {
      try {
        const res = await schedule(() => fetchImpl(track.url, {
          headers: { 'user-agent': UA, referer: page, accept: 'application/json, text/plain, */*' },
          signal: AbortSignal.timeout(timeoutMs),
        }))
        const j = await res.json()
        const segments = (Array.isArray(j?.body) ? j.body : []).map((line) => ({
          from: Number(line.from) || 0,
          to: Number(line.to) || 0,
          text: String(line.content ?? '').trim(),
        })).filter((line) => line.text)
        if (segments.length) return { ok: true, track: publicTrack(track), segments }
      } catch {
        // Try the next track.
      }
    }
    return { ok: false, code: 'SUB_FETCH', message: '字幕轨拿到了，但正文没拉下来（链接可能过期）' }
  }

  async function audioStreams(bvid, cid) {
    const id = String(bvid ?? '')
    const r = await readJson('/x/player/playurl', { bvid: id, cid: Number(cid) || 0, qn: 64, fnval: 16, fourk: 0 }, {
      referer: `https://www.bilibili.com/video/${id}`,
    })
    if (!r.ok) return { ok: false, code: r.code, message: r.message, audio: [] }
    const list = Array.isArray(r.data?.dash?.audio) ? r.data.dash.audio : []
    const audio = list.map((item) => {
      const urls = [item.baseUrl, item.base_url, ...(Array.isArray(item.backupUrl) ? item.backupUrl : []), ...(Array.isArray(item.backup_url) ? item.backup_url : [])]
        .filter((url, index, all) => typeof url === 'string' && url.startsWith('http') && all.indexOf(url) === index)
      return { id: Number(item.id) || 0, bandwidth: Number(item.bandwidth) || 0, codecs: String(item.codecs ?? ''), urls }
    }).filter((item) => item.urls.length > 0).sort((a, b) => a.bandwidth - b.bandwidth)
    if (!audio.length) return { ok: false, code: 'NO_AUDIO', message: 'B 站没有返回可下载的音频流', audio: [] }
    return { ok: true, audio }
  }

  async function readVcJson(path, params = {}) {
    await ensureBuvid()
    const query = Object.keys(params)
      .filter((key) => params[key] !== undefined && params[key] !== null && params[key] !== '')
      .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(params[key]))}`)
      .join('&')
    try {
      const res = await schedule(() => fetchImpl(`${VC_API}${path}${query ? `?${query}` : ''}`, {
        headers: {
          'user-agent': UA,
          referer: 'https://message.bilibili.com/',
          accept: 'application/json, text/plain, */*',
          'accept-language': 'zh-CN,zh;q=0.9',
          ...(cookieHeader() ? { cookie: cookieHeader() } : {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      }))
      let json
      try { json = await res.json() } catch {
        return { ok: false, code: 'BAD_JSON', message: `B 站返回了非 JSON（HTTP ${res.status}）`, data: null }
      }
      if (json?.code !== 0) {
        return { ok: false, code: json?.code ?? 'ERROR', message: String(json?.message ?? 'B 站接口错误').slice(0, 200), data: null }
      }
      return { ok: true, code: 0, data: json?.data ?? null }
    } catch (error) {
      return { ok: false, code: 'NETWORK', message: String(error?.message ?? error).slice(0, 200), data: null }
    }
  }

  async function inboxUnread() {
    const r = await readJson('/x/msgfeed/unread', { build: 0, mobi_app: 'web' })
    if (!r.ok) return r
    const source = r.data ?? {}
    const counts = {}
    for (const key of ['reply', 'at', 'chat', 'like', 'recv_like', 'recv_reply', 'coin', 'danmu', 'favorite', 'sys_msg', 'up']) {
      counts[key] = Number(source[key]) || 0
    }
    return { ok: true, counts }
  }

  async function inboxFeed(kind, { page = 1, limit = 10 } = {}) {
    if (kind !== 'reply' && kind !== 'at') return { ok: false, code: 'BAD_KIND', message: 'kind 只能是 reply 或 at', items: [] }
    const r = await readJson(`/x/msgfeed/${kind}`, {
      pn: Math.max(1, Math.min(20, Number(page) || 1)),
      ps: Math.max(1, Math.min(20, Number(limit) || 10)),
      platform: 'web',
    }, { referer: 'https://message.bilibili.com/' })
    if (!r.ok) return { ...r, items: [] }
    return {
      ok: true,
      items: (r.data?.items ?? []).map((entry) => mapMsgfeedItem(entry, kind)),
      cursor: r.data?.cursor ?? null,
    }
  }

  async function dmSessions({ limit = 20 } = {}) {
    const r = await readVcJson('/session_svr/v1/session_svr/get_sessions', {
      session_type: 1, group_fold: 1, unfold_fold: 0, sort_rule: 2, build: 0, mobi_app: 'web',
    })
    if (!r.ok) return { ...r, items: [] }
    return {
      ok: true,
      items: (r.data?.session_list ?? []).slice(0, Math.max(1, Math.min(20, Number(limit) || 20))).map(mapDmSession),
      has_more: Boolean(r.data?.has_more),
    }
  }

  async function dmMessages(talkerId, { limit = 20, beginSeqno } = {}) {
    const id = String(talkerId ?? '').trim()
    if (!/^\d+$/.test(id)) return { ok: false, code: 'BAD_TALKER', message: 'talker_id 必须是数字', items: [] }
    const who = await whoami()
    const selfMid = who.ok ? Number(who.mid) || 0 : 0
    const params = {
      talker_id: id, session_type: 1, size: Math.max(1, Math.min(20, Number(limit) || 20)),
      build: 0, mobi_app: 'web',
    }
    if (beginSeqno !== undefined && beginSeqno !== null && String(beginSeqno).trim() !== '') params.begin_seqno = String(beginSeqno).trim()
    const r = await readVcJson('/svr_sync/v1/svr_sync/fetch_session_msgs', params)
    if (!r.ok) return { ...r, items: [] }
    const items = (r.data?.messages ?? []).map((message) => mapDmMessage(message, selfMid)).sort((a, b) => a.time - b.time)
    return {
      ok: true,
      talker_id: id,
      items,
      has_more: Boolean(r.data?.has_more),
      min_seqno: String(r.data?.min_seqno ?? ''),
      max_seqno: String(r.data?.max_seqno ?? ''),
    }
  }

  return {
    whoami,
    popular,
    search,
    view,
    replies,
    subReplies,
    sendComment,
    subtitleInfo,
    subtitleTranscript,
    audioStreams,
    inboxUnread,
    inboxFeed,
    dmSessions,
    dmMessages,
    setCookie(value) { jar = normalizeBiliCookie(value); return Boolean(jar) },
    hasCookie: () => Boolean(jar),
    canWrite: () => Boolean(jar && cookieValue(jar, 'bili_jct')),
  }
}

export function createBiliAuthStore(filePath) {
  function read() {
    try {
      const data = JSON.parse(readFileSync(filePath, 'utf8'))
      return { cookie: String(data.cookie ?? ''), account: data.account ?? null, savedAt: data.savedAt ?? null }
    } catch {
      return { cookie: '', account: null, savedAt: null }
    }
  }
  return {
    filePath,
    read,
    save(cookie, account = null) {
      mkdirSync(dirname(filePath), { recursive: true })
      const tmp = `${filePath}.tmp`
      writeFileSync(tmp, JSON.stringify({ cookie, account, savedAt: new Date().toISOString() }), { encoding: 'utf8', mode: 0o600 })
      renameSync(tmp, filePath)
      return read()
    },
    clear() {
      try { rmSync(filePath, { force: true }) } catch { /* already gone */ }
    },
  }
}

export async function beginBiliQrLogin(fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(`${PASSPORT}/x/passport-login/web/qrcode/generate?source=main-fe-header`, {
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(15_000),
  })
  const j = await res.json()
  if (j?.code !== 0 || !j?.data?.qrcode_key) {
    return { ok: false, code: j?.code ?? 'ERROR', message: String(j?.message ?? '生成二维码失败') }
  }
  return { ok: true, url: String(j.data.url), qrcodeKey: String(j.data.qrcode_key) }
}

export function cookieFromSetCookie(headers) {
  let lines = []
  try { lines = typeof headers?.getSetCookie === 'function' ? headers.getSetCookie() : [] } catch { lines = [] }
  if (!lines.length) {
    const raw = headers?.get?.('set-cookie') ?? ''
    if (raw) lines = String(raw).split(/,(?=\s*[A-Za-z0-9_]+=)/)
  }
  const got = {}
  for (const line of lines) {
    const head = String(line).split(';')[0]
    const i = head.indexOf('=')
    if (i <= 0) continue
    const name = head.slice(0, i).trim()
    if (WANT_COOKIES.includes(name)) got[name] = head.slice(i + 1).trim()
  }
  return WANT_COOKIES.filter((name) => got[name]).map((name) => `${name}=${got[name]}`).join('; ')
}

export async function pollBiliQrLogin(qrcodeKey, fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl(`${PASSPORT}/x/passport-login/web/qrcode/poll?source=main-fe-header&qrcode_key=${encodeURIComponent(qrcodeKey)}`, {
      headers: { 'user-agent': UA },
      signal: AbortSignal.timeout(15_000),
    })
    const j = await res.json()
    if (j?.code !== 0) return { status: 'error', message: String(j?.message ?? `B 站返回 ${j?.code}`) }
    const code = Number(j?.data?.code ?? j?.code)
    if (code === 86101) return { status: 'waiting' }
    if (code === 86090) return { status: 'scanned' }
    if (code === 86038) return { status: 'expired' }
    if (code !== 0) return { status: 'error', message: String(j?.data?.message ?? code) }
    const cookie = cookieFromSetCookie(res.headers)
    if (!cookie.includes('SESSDATA=')) return { status: 'error', message: '登录成功但 B 站没有返回 SESSDATA' }
    return { status: 'confirmed', cookie }
  } catch (error) {
    return { status: 'error', message: String(error?.message ?? error) }
  }
}

export { cookieValue }
