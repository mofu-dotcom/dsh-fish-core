/**
 * Pure-Node Bilibili web uploader.
 *
 * Flow adapted from dsh-bilibili-upload 0.6.0 (MIT, fubai-fenzhi):
 * preupload -> UPOS init / chunk PUTs / finish -> optional cover -> add/v3 -> readback.
 * No binary, no cookie logging. The caller must still gate this behind
 * fish-core's approval flow and the public_post policy.
 */
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'

export const UPLOAD_API = 'https://member.bilibili.com'
export const UPLOAD_REFERER = 'https://member.bilibili.com/platform/upload/video/frame'
export const UPLOAD_PROFILE = 'ugcfx/bup'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

export class BiliUploadError extends Error {
  constructor(code, message, detail = undefined) {
    super(message)
    this.name = 'BiliUploadError'
    this.code = code
    this.detail = detail
  }
}

function stop(code, message, detail) {
  throw new BiliUploadError(code, message, detail)
}

function cookieValue(cookie, name) {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(String(cookie ?? ''))
  return m ? m[1] : ''
}

function hasMagic(bytes, signature) {
  return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value)
}

function imageMime(path, bytes) {
  if (hasMagic(bytes, [0x89, 0x50, 0x4e, 0x47])) return 'image/png'
  if (hasMagic(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (hasMagic(bytes, [0x47, 0x49, 0x46])) return 'image/gif'
  const ext = extname(path).toLowerCase()
  return ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.gif' ? 'image/gif' : 'image/png'
}

/** Validate a publish request before any network traffic. */
export function normalizePublishFields(input = {}, now = Date.now()) {
  const video = String(input.video ?? '').trim()
  if (!video) stop('E_VIDEO', 'video 不能为空')
  let size
  try {
    const st = statSync(video)
    if (!st.isFile()) stop('E_VIDEO', `不是文件：${video}`)
    size = st.size
  } catch (error) {
    if (error instanceof BiliUploadError) throw error
    stop('E_VIDEO_MISSING', `视频不存在：${video}`)
  }
  if (!size) stop('E_VIDEO_EMPTY', `视频为空：${video}`)

  const title = String(input.title ?? '').trim()
  if (!title) stop('E_TITLE', 'title 不能为空')
  if (title.length > 80) stop('E_TITLE_LEN', `标题 ${title.length} 字符，超过 80`)
  const desc = String(input.desc ?? '')
  if (desc.length > 2000) stop('E_DESC_LEN', `简介 ${desc.length} 字符，超过 2000`)
  const rawTags = Array.isArray(input.tags) ? input.tags.filter(Boolean).map(String).join(',') : String(input.tags ?? '')
  const tags = rawTags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean).join(',')
  if (!tags) stop('E_TAGS', 'tags 不能为空')
  if (tags.length > 200) stop('E_TAGS_LEN', `标签合计 ${tags.length} 字符，超过 200`)

  const tid = input.tid === undefined || input.tid === null || input.tid === '' ? 21 : Number(input.tid)
  if (!Number.isInteger(tid) || tid <= 0) stop('E_TID', 'tid 必须是正整数；默认 21（生活 · 日常）')
  const copyright = input.copyright === undefined ? 1 : Number(input.copyright)
  if (![1, 2].includes(copyright)) stop('E_COPYRIGHT', 'copyright 只能是 1（自制）或 2（转载）')
  const source = String(input.source ?? '').trim()
  if (copyright === 2 && !source) stop('E_SOURCE', '转载（copyright=2）必须提供 source')

  const publishAt = Number(input.publish_at ?? 0) || 0
  if (publishAt) {
    if (!Number.isInteger(publishAt) || String(publishAt).length !== 10) stop('E_DTIME', 'publish_at 必须是 10 位 Unix 秒')
    if (publishAt * 1000 < now + 4 * 3600_000) stop('E_DTIME_SOON', 'publish_at 距现在不足 4 小时')
  }
  const cover = String(input.cover ?? '').trim()
  if (cover) {
    try {
      if (!statSync(cover).isFile()) throw new Error('not a file')
    } catch {
      stop('E_COVER', `封面不存在：${cover}`)
    }
  }
  const missionId = input.mission_id === undefined || input.mission_id === null || input.mission_id === ''
    ? 0 : Number(input.mission_id)
  if (missionId && (!Number.isInteger(missionId) || missionId < 0 || String(missionId).length > 10)) {
    stop('E_MISSION', 'mission_id 必须是 10 位以内数字')
  }
  return {
    video,
    size,
    filename: basename(video),
    title,
    desc,
    tags,
    tid,
    cover,
    onlySelf: input.only_self !== false,
    publishAt,
    copyright,
    source,
    missionId,
    noReprint: 0,
  }
}

function responseJson(response, text) {
  try {
    return JSON.parse(text)
  } catch {
    return { _raw: text.slice(0, 400) }
  }
}

/**
 * Create an uploader bound to one local cookie. The cookie is kept in closure
 * and never included in thrown errors or return values.
 */
export function createBiliUploader({ cookie = '', fetchImpl = globalThis.fetch, now = () => Date.now(), timeoutMs = 120_000 } = {}) {
  const jar = String(cookie ?? '').trim()
  const csrf = cookieValue(jar, 'bili_jct')

  function headers(extra = {}, withCookie = true) {
    return {
      'user-agent': UA,
      referer: UPLOAD_REFERER,
      ...(withCookie && jar ? { cookie: jar } : {}),
      ...extra,
    }
  }

  async function readJson(url, options = {}) {
    const response = await fetchImpl(url, { ...options, redirect: 'follow' })
    const text = await response.text()
    return { status: response.status, response, body: responseJson(response, text), text }
  }

  function signalFor(signal) {
    const timeout = AbortSignal.timeout(timeoutMs)
    return signal ? AbortSignal.any([signal, timeout]) : timeout
  }

  async function preupload(fields, signal) {
    const query = new URLSearchParams({
      profile: UPLOAD_PROFILE,
      name: fields.filename,
      size: String(fields.size),
      r: 'upos',
      ssl: '0',
      version: '2.14.0',
      build: '2100400',
    })
    const r = await readJson(`${UPLOAD_API}/preupload?${query}`, { headers: headers({}, true), signal: signalFor(signal) })
    if (r.body.OK !== 1) stop('E_PREUPLOAD', `preupload 失败 status=${r.status}`, r.body)
    if (!r.body.endpoint || !r.body.upos_uri) stop('E_PREUPLOAD_FIELDS', 'preupload 缺 endpoint/upos_uri', r.body)
    if (!r.body.biz_id) stop('E_PREUPLOAD_BIZ', 'preupload 未返回 biz_id', r.body)
    return r.body
  }

  async function uploadChunks(fields, pre, signal, onProgress) {
    const endpoint = String(pre.endpoint).startsWith('//') ? `https:${pre.endpoint}` : String(pre.endpoint)
    const path = String(pre.upos_uri).replace(/^upos:\/\//, '/')
    const chunkSize = Number(pre.chunk_size)
    if (!chunkSize) stop('E_CHUNK_SIZE', 'preupload 未返回 chunk_size')
    const auth = { 'x-upos-auth': pre.auth }
    const bizId = String(pre.biz_id)
    const total = Math.ceil(fields.size / chunkSize)
    const initQuery = new URLSearchParams({
      uploads: '', output: 'json', profile: UPLOAD_PROFILE,
      filesize: String(fields.size), partsize: String(chunkSize), biz_id: bizId,
    })
    const init = await readJson(`${endpoint}${path}?${initQuery}`, {
      method: 'POST', headers: headers(auth, false), signal: signalFor(signal),
    })
    if (init.body?.OK !== 1 || !init.body.upload_id) stop('E_INIT', 'UPOS init 失败', init.body)
    const uploadId = String(init.body.upload_id)
    onProgress?.({ stage: 'init', totalParcels: total, chunkBytes: chunkSize })

    const fd = openSync(fields.video, 'r')
    try {
      for (let index = 1; index <= total; index += 1) {
        const start = (index - 1) * chunkSize
        const length = Math.min(chunkSize, fields.size - start)
        const buffer = Buffer.alloc(length)
        const got = readSync(fd, buffer, 0, length, start)
        if (got !== length) stop('E_READ_CHUNK', `读取第 ${index} 段失败（${got}/${length}）`)
        const query = new URLSearchParams({
          partNumber: String(index), uploadId, chunk: String(index - 1), chunks: String(total),
          size: String(length), start: String(start), end: String(start + length), total: String(fields.size),
        })
        const response = await fetchImpl(`${endpoint}${path}?${query}`, {
          method: 'PUT',
          headers: headers({ ...auth, 'content-type': 'application/octet-stream' }, false),
          body: buffer,
          signal: signalFor(signal),
        })
        const text = await response.text()
        if (!response.ok) stop('E_PART', `第 ${index}/${total} 段上传失败 HTTP ${response.status} ${text.slice(0, 120)}`)
        if (text !== 'MULTIPART_PUT_SUCCESS' && text !== '') stop('E_PART_BODY', `第 ${index}/${total} 段返回异常：${text.slice(0, 120)}`)
        onProgress?.({ stage: 'part', part: index, total, bytes: length })
      }
    } finally {
      closeSync(fd)
    }

    const finishQuery = new URLSearchParams({ output: 'json', name: fields.filename, profile: UPLOAD_PROFILE, uploadId, biz_id: bizId })
    const parts = Array.from({ length: total }, (_, index) => ({ partNumber: index + 1, eTag: 'etag' }))
    const finish = await readJson(`${endpoint}${path}?${finishQuery}`, {
      method: 'POST',
      headers: headers({ ...auth, 'content-type': 'application/json; charset=UTF-8' }, false),
      body: JSON.stringify({ parts }),
      signal: signalFor(signal),
    })
    if (finish.body?.OK !== 1) stop('E_FINISH', `UPOS finish 失败 HTTP ${finish.status}`, finish.body)
    const key = String(finish.body.key || '').replace(/^\//, '')
    if (!key) stop('E_FINISH_KEY', 'UPOS finish 未返回 key')
    return { filename: key.replace(/\.[^.]+$/, ''), cid: Number(bizId), key }
  }

  async function uploadCover(fields, signal) {
    if (!fields.cover) return ''
    const bytes = readFileSync(fields.cover)
    const mime = imageMime(fields.cover, bytes)
    const response = await fetchImpl(`${UPLOAD_API}/x/vu/web/cover/up?csrf=${encodeURIComponent(csrf)}`, {
      method: 'POST',
      headers: headers({ 'content-type': 'application/x-www-form-urlencoded' }, true),
      body: new URLSearchParams({ cover: `data:${mime};base64,${bytes.toString('base64')}` }),
      signal: signalFor(signal),
    })
    const text = await response.text()
    const body = responseJson(response, text)
    if (body.code !== 0 || !body.data?.url) stop('E_COVER_UPLOAD', `封面上传失败 HTTP ${response.status} code=${body.code}`, body)
    return String(body.data.url)
  }

  async function submit(fields, upload, coverUrl, signal) {
    const payload = {
      copyright: fields.copyright,
      source: fields.source,
      tid: fields.tid,
      cover: coverUrl,
      title: fields.title,
      no_reprint: fields.noReprint,
      desc: fields.desc,
      tag: fields.tags,
      videos: [{ title: fields.title, desc: '', filename: upload.filename, cid: upload.cid }],
      dtime: fields.publishAt,
      is_only_self: fields.onlySelf ? 1 : 0,
    }
    if (fields.missionId) payload.mission_id = fields.missionId
    const query = new URLSearchParams({ csrf, t: String(now()) })
    const r = await readJson(`${UPLOAD_API}/x/vu/web/add/v3?${query}`, {
      method: 'POST',
      headers: headers({ 'content-type': 'application/json', referer: `${UPLOAD_API}/platform/upload-manager/article` }, true),
      body: JSON.stringify(payload),
      signal: signalFor(signal),
    })
    if (r.body.code !== 0 || !r.body.data?.bvid) {
      stop('E_SUBMIT', `add/v3 失败 HTTP ${r.status} code=${r.body.code} ${r.body.message || r.body.msg || ''}`, r.body)
    }
    return r.body.data
  }

  async function readback(bvid) {
    if (!jar) stop('NOT_LOGIN', '未登录 B 站')
    const r = await readJson(`${UPLOAD_API}/x/web/archives?status=is_pubing,pubed,not_pubed&pn=1&ps=30&coop=1`, {
      headers: headers({}, true),
    })
    if (r.body.code !== 0) stop('E_READBACK', 'archives 读取失败', r.body)
    const list = Array.isArray(r.body.data?.arc_audits) ? r.body.data.arc_audits : []
    const hit = list.map((item) => item.Archive ?? item).find((item) => item.bvid === bvid)
    if (!hit) return { found: false }
    return {
      found: true,
      bvid: hit.bvid,
      aid: hit.aid,
      title: hit.title,
      state: hit.state,
      state_desc: hit.state_desc,
      dtime: hit.dtime,
      ptime: hit.ptime,
      tid: hit.tid,
      copyright: hit.copyright,
      mission_id: hit.mission_id,
      is_only_self: hit.is_only_self,
    }
  }

  async function publish(fields, { signal, onProgress } = {}) {
    if (!jar) stop('NOT_LOGIN', '没有 B 站登录态')
    if (!csrf) stop('NO_CSRF', 'cookie 里没有 bili_jct，不能投稿')
    const pre = await preupload(fields, signal)
    onProgress?.({ stage: 'preupload' })
    const upload = await uploadChunks(fields, pre, signal, onProgress)
    onProgress?.({ stage: 'finish', key: upload.key })
    const coverUrl = await uploadCover(fields, signal)
    onProgress?.({ stage: 'submit' })
    const data = await submit(fields, upload, coverUrl, signal)
    let readbackResult = null
    try {
      readbackResult = await readback(data.bvid)
    } catch {
      readbackResult = null
    }
    return { ok: true, bvid: data.bvid, aid: data.aid ?? null, cid: upload.cid, readback: readbackResult }
  }

  return { publish, readback }
}

export function publicPublishPreview(fields) {
  return {
    file: fields.video,
    filename: fields.filename,
    size_bytes: fields.size,
    size_mb: Number((fields.size / 1024 / 1024).toFixed(2)),
    title: fields.title,
    desc_chars: fields.desc.length,
    tags: fields.tags,
    tid: fields.tid,
    cover: fields.cover || '',
    visibility: fields.onlySelf ? 'only_self' : 'public',
    publish_at: fields.publishAt,
    copyright: fields.copyright,
    source: fields.source,
    mission_id: fields.missionId,
  }
}
