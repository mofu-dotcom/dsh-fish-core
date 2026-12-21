import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  beginBiliQrLogin,
  cookieFromSetCookie,
  createBiliAuthStore,
  createBiliClient,
  mixinKey,
  signQuery,
} from '../lib/bilibili.js'
import { createBilibiliToolDefinitions } from '../lib/bilibili-tools.js'
import {
  createBiliUploader,
  normalizePublishFields,
  publicPublishPreview,
} from '../lib/bilibili-upload.js'
import {
  createTranscriptCache,
  formatTime,
  searchTranscript,
  sliceTranscript,
  transcriptSummary,
} from '../lib/bilibili-transcript.js'
import { getAsrStatus, makeWavChunk, splitAsrSentences } from '../lib/local-asr.js'
import { FishCore } from '../lib/core.js'

function jsonResponse(value) {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
}

const COOKIE = 'SESSDATA=test; bili_jct=csrf123; buvid3=x; DedeUserID=42'

test('WBI 签名：mixin key 是 32 位，query 带排序后的 wts 与 w_rid', () => {
  const key = mixinKey('7cd084941338484aae1ad9425b84077c', '4932caff0ff746eab6f01bf08b70ac45')
  assert.equal(key.length, 32)
  assert.match(key, /^[0-9a-f]{32}$/)
  const query = signQuery({ keyword: '猫', page: 1 }, key, 1700000000)
  assert.match(query, /^keyword=.*&page=1&wts=1700000000&w_rid=[0-9a-f]{32}$/)
})

test('bili 公共数据：popular / search / view / replies 的解析与 WBI', async () => {
  const calls = []
  const fakeFetch = async (url) => {
    calls.push(String(url))
    if (String(url).includes('/x/web-interface/nav')) {
      return jsonResponse({
        code: -101, message: '账号未登录', data: {
          isLogin: false,
          wbi_img: { img_url: 'https://i0.hdslb.com/bfs/wbi/abc.png', sub_url: 'https://i0.hdslb.com/bfs/wbi/def.png' },
        },
      })
    }
    if (String(url).includes('/x/web-interface/search/type')) {
      return jsonResponse({ code: 0, data: { result: [{ bvid: 'BV1search', aid: 2, title: '<em>猫</em> 视频', author: 'up', play: 9 }] } })
    }
    if (String(url).includes('/x/web-interface/popular')) {
      return jsonResponse({ code: 0, data: { list: [{ bvid: 'BV1pop', aid: 1, title: '热门', owner: { name: 'up' }, stat: { view: 100 } }] } })
    }
    if (String(url).includes('/x/web-interface/view')) {
      return jsonResponse({ code: 0, data: { bvid: 'BV1pop', aid: 1, title: '热门', desc: '简介', owner: { name: 'up' }, stat: { reply: 7 }, pages: [{ cid: 99 }] } })
    }
    if (String(url).includes('/x/v2/reply/reply')) {
      return jsonResponse({ code: 0, data: { page: { count: 1 }, replies: [{ rpid: 11, mid: 9, member: { uname: '路人' }, content: { message: '楼中楼' }, like: 1 }] } })
    }
    if (String(url).includes('/x/v2/reply')) {
      return jsonResponse({ code: 0, data: { page: { count: 7 }, replies: [{ rpid: 10, mid: 8, member: { uname: '读者' }, content: { message: '好看' }, like: 2, rcount: 1 }] } })
    }
    throw new Error(`unexpected url ${url}`)
  }
  const client = createBiliClient({ cookie: COOKIE, fetchImpl: fakeFetch, minIntervalMs: 0, now: () => 1700000000000 })

  const popular = await client.popular(3)
  assert.equal(popular.ok, true)
  assert.equal(popular.items[0].bvid, 'BV1pop')
  assert.equal(popular.items[0].view, 100)
  assert.equal(popular.items[0].url, 'https://www.bilibili.com/video/BV1pop')

  const search = await client.search('猫', 2)
  assert.equal(search.ok, true)
  assert.equal(search.items[0].title, '猫 视频')
  assert.ok(calls.some((url) => url.includes('/x/web-interface/search/type') && url.includes('w_rid=')))

  const view = await client.view('BV1pop')
  assert.equal(view.ok, true)
  assert.equal(view.data.desc, '简介')
  assert.equal(view.data.cid, 99)

  const replies = await client.replies('BV1pop', { limit: 2 })
  assert.equal(replies.ok, true)
  assert.equal(replies.total, 7)
  assert.equal(replies.items[0].text, '好看')
  const subs = await client.subReplies('BV1pop', 10)
  assert.equal(subs.items[0].text, '楼中楼')
})

test('写评论需要登录与 csrf，表单里带 oid/root/parent', async () => {
  let post = null
  const fakeFetch = async (url, init) => {
    if (String(url).includes('/x/web-interface/view')) {
      return jsonResponse({ code: 0, data: { bvid: 'BV1x', aid: 123, title: 't', owner: {}, stat: {}, pages: [] } })
    }
    if (String(url).includes('/x/v2/reply/add')) {
      post = Object.fromEntries(new URLSearchParams(init.body))
      return jsonResponse({ code: 0, data: { rpid: 987 } })
    }
    throw new Error(`unexpected url ${url}`)
  }
  const anonymous = createBiliClient({ fetchImpl: fakeFetch, minIntervalMs: 0 })
  assert.equal((await anonymous.sendComment('BV1x', 'hi')).code, 'NOT_LOGIN')

  const client = createBiliClient({ cookie: COOKIE, fetchImpl: fakeFetch, minIntervalMs: 0 })
  const sent = await client.sendComment('BV1x', '你好', 55, 44)
  assert.equal(sent.ok, true)
  assert.equal(sent.rpid, 987)
  assert.equal(post.message, '你好')
  assert.equal(post.oid, '123')
  assert.equal(post.root, '44')
  assert.equal(post.parent, '55')
  assert.equal(post.csrf, 'csrf123')
  assert.equal(post.csrf_token, 'csrf123')
})

test('cookie 提取与本地 auth store 存取', () => {
  const headers = { getSetCookie: () => ['SESSDATA=abc; Path=/', 'bili_jct=xyz; Path=/', 'evil=no; Path=/'] }
  assert.equal(cookieFromSetCookie(headers), 'SESSDATA=abc; bili_jct=xyz')
  const dir = mkdtempSync(join(tmpdir(), 'fish-bili-auth-'))
  try {
    const path = join(dir, 'bilibili-auth.json')
    const store = createBiliAuthStore(path)
    assert.equal(store.read().cookie, '')
    store.save('SESSDATA=abc; bili_jct=xyz', { mid: 1, uname: '鱼' })
    assert.equal(existsSync(path), true)
    assert.equal(store.read().cookie, 'SESSDATA=abc; bili_jct=xyz')
    assert.equal(store.read().account.uname, '鱼')
    store.clear()
    assert.equal(store.read().cookie, '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('扫码登录 generate 的响应被正常解析', async () => {
  const fakeFetch = async (url) => {
    assert.match(String(url), /passport-login\/web\/qrcode\/generate/)
    return jsonResponse({ code: 0, data: { url: 'https://account.bilibili.com/scan?qrcode_key=k', qrcode_key: 'k' } })
  }
  const result = await beginBiliQrLogin(fakeFetch)
  assert.deepEqual(result, { ok: true, url: 'https://account.bilibili.com/scan?qrcode_key=k', qrcodeKey: 'k' })
})

test('bili_comment：审批拒绝就不发送，allowed-once 才发送', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fish-bili-tool-'))
  const core = new FishCore({ dbPath: ':memory:' })
  try {
    core.createCharacter({ name: '小满', mbti: 'INFP' })
    createBiliAuthStore(join(dir, 'bilibili-auth.json')).save('SESSDATA=x; bili_jct=y; buvid3=z', { mid: 1, uname: '测试号' })
    let sent = 0
    let requested = 0
    let outcome = 'rejected'
    const fakeClient = {
      canWrite: () => true,
      hasCookie: () => true,
      whoami: async () => ({ ok: true, loggedIn: true, uname: '测试号', mid: 1 }),
      setCookie: () => {},
      sendComment: async () => { sent += 1; return { ok: true, rpid: 456 } },
    }
    const tools = createBilibiliToolDefinitions(core, {
      dataDir: dir,
      clientFactory: () => fakeClient,
      approval: {
        request: async (req) => {
          requested += 1
          assert.equal(req.toolName, 'bili_comment')
          assert.match(req.reason, /B 站/)
          return outcome
        },
      },
    })
    const commentTool = tools.find((tool) => tool.name === 'bili_comment')
    const exec = { agent: { id: 'test' }, callId: 'call_1', signal: new AbortController().signal }
    const rejected = await commentTool.execute({ bvid: 'BV1test', text: '你好' }, exec)
    assert.equal(rejected.code, 'NOT_APPROVED')
    assert.equal(sent, 0)
    assert.equal(requested, 1)

    outcome = 'allowed-once'
    const allowed = await commentTool.execute({ bvid: 'BV1test', text: '你好' }, exec)
    assert.equal(allowed.ok, true)
    assert.equal(allowed.rpid, 456)
    assert.equal(sent, 1)
    assert.equal(requested, 2)
  } finally {
    core.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('字幕缓存可写读；搜索返回少量带时间戳的上下文；分段读取尊重 maxChars', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fish-transcript-'))
  const segs = [
    { from: 0, to: 5, text: '大家好，今天聊聊人工智能。' },
    { from: 5, to: 10, text: '大模型现在可以读视频字幕了。' },
    { from: 10, to: 15, text: '不过看完视频需要花不少 token。' },
    { from: 15, to: 20, text: '所以我们先读字幕，再按问题取片段。' },
  ]
  const record = { version: 1, bvid: 'BV1test', title: 't', fetchedAt: '2026-12-20T00:00:00.000Z', chars: 57, track: { lan: 'zh-CN', lanDoc: '中文', ai: false }, segments: segs }
  try {
    const cache = createTranscriptCache(join(dir, 'cache', 'transcripts'))
    cache.write(record)
    assert.equal(cache.read('BV1test').title, 't')
    assert.equal(cache.read('BVnope'), null)
    assert.equal(transcriptSummary(record).segments, 4)
    const found = searchTranscript(record, '字幕 token', { maxChars: 1000 })
    assert.ok(found.hits >= 1)
    assert.ok(found.items.some((s) => s.text.includes('大模型')))
    assert.ok(found.items.every((s) => typeof s.time === 'string' && s.time.includes(':')))
    const limited = sliceTranscript(record, { startSeconds: 5, endSeconds: 16, maxChars: 20 })
    assert.equal(limited.truncated, true)
    assert.ok(limited.returnedChars <= 20)
    assert.equal(limited.nextStartSeconds, 10)
    assert.equal(formatTime(3723), '1:02:03')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('字幕接口用 WBI 签名；正文只从 B 站字幕 CDN 取', async () => {
  const urls = []
  const fakeFetch = async (url) => {
    urls.push(String(url))
    if (String(url).includes('/x/web-interface/nav')) {
      return jsonResponse({ code: 0, data: { isLogin: true, wbi_img: { img_url: 'https://i0.hdslb.com/bfs/wbi/abc.png', sub_url: 'https://i0.hdslb.com/bfs/wbi/def.png' } } })
    }
    if (String(url).includes('/x/player/wbi/v2')) {
      assert.match(String(url), /bvid=BV1sub/)
      assert.match(String(url), /w_rid=/)
      return jsonResponse({ code: 0, data: { subtitle: { subtitles: [
        { lan: 'ai-zh', lan_doc: '中文（自动生成）', ai_type: 1, subtitle_url: '//aisubtitle.hdslb.com/sub.json' },
      ] } } })
    }
    if (String(url).includes('aisubtitle.hdslb.com/sub.json')) {
      return jsonResponse({ body: [{ from: 0.5, to: 3.2, content: '第一句' }, { from: 3.3, to: 6, content: '第二句' }] })
    }
    throw new Error(`unexpected url ${url}`)
  }
  const client = createBiliClient({ cookie: COOKIE, fetchImpl: fakeFetch, minIntervalMs: 0 })
  const info = await client.subtitleInfo('BV1sub', 123)
  assert.equal(info.ok, true)
  assert.equal(info.tracks[0].lan, 'ai-zh')
  assert.equal(info.tracks[0].ai, true)
  const got = await client.subtitleTranscript('BV1sub', 123)
  assert.equal(got.ok, true)
  assert.equal(got.track.ai, true)
  assert.equal(got.segments[1].text, '第二句')
  assert.ok(urls.some((url) => url.includes('aisubtitle.hdslb.com')))
})

test('投稿：preupload → 分片 PUT → finish → 封面上传 → add/v3 → 回读', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fish-bili-publish-'))
  try {
    const video = join(dir, 'clip.mp4')
    writeFileSync(video, Buffer.from('0123456789'))
    const cover = join(dir, 'cover.png')
    writeFileSync(cover, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]))
    const fields = normalizePublishFields({ video, title: '测试投稿', desc: '简介', tags: '测试,生活', cover }, 1700000000000)
    assert.equal(fields.size, 10)
    assert.equal(fields.onlySelf, true)
    assert.equal(publicPublishPreview(fields).size_mb, 0)
    assert.equal(publicPublishPreview(fields).visibility, 'only_self')

    const calls = []
    let submitted = null
    const fakeFetch = async (url, options = {}) => {
      const u = String(url)
      const method = options.method || 'GET'
      calls.push({ url: u, method, headers: options.headers || {}, body: options.body })
      if (u.startsWith('https://member.bilibili.com/preupload?')) {
        return jsonResponse({ OK: 1, endpoint: '//upos.test', upos_uri: 'upos://ugcfx/clip.mp4', biz_id: 900, chunk_size: 4, auth: 'auth-key' })
      }
      if (u.startsWith('https://upos.test/ugcfx/clip.mp4?')) {
        const q = new URL(u).searchParams
        if (q.has('uploads')) return jsonResponse({ OK: 1, upload_id: 'upload-id' })
        if (method === 'PUT') return new Response('MULTIPART_PUT_SUCCESS', { status: 200 })
        if (q.has('uploadId')) return jsonResponse({ OK: 1, key: '/ugcfx/uploaded-file.mp4' })
      }
      if (u.includes('/x/vu/web/cover/up?')) return jsonResponse({ code: 0, data: { url: 'https://i0.hdslb.com/cover.png' } })
      if (u.includes('/x/vu/web/add/v3?')) {
        submitted = JSON.parse(options.body)
        return jsonResponse({ code: 0, data: { bvid: 'BV1uploaded', aid: 77 } })
      }
      if (u.includes('/x/web/archives?')) {
        return jsonResponse({ code: 0, data: { arc_audits: [{ Archive: { bvid: 'BV1uploaded', aid: 77, title: '测试投稿', state: 1, state_desc: '正常', dtime: 0, ptime: 0, tid: 21, copyright: 1, mission_id: 0, is_only_self: 1 } }] } })
      }
      throw new Error(`unexpected url ${u}`)
    }
    const uploader = createBiliUploader({ cookie: COOKIE, fetchImpl: fakeFetch, now: () => 1700000000000 })
    const result = await uploader.publish(fields)
    assert.equal(result.ok, true)
    assert.equal(result.bvid, 'BV1uploaded')
    assert.equal(result.cid, 900)
    assert.equal(result.readback.found, true)
    assert.equal(submitted.title, '测试投稿')
    assert.equal(submitted.is_only_self, 1)
    assert.equal(submitted.cover, 'https://i0.hdslb.com/cover.png')
    assert.equal(submitted.videos[0].filename, 'ugcfx/uploaded-file')
    assert.equal(submitted.videos[0].cid, 900)
    const put = calls.filter((call) => call.method === 'PUT')
    assert.equal(put.length, 3)
    assert.deepEqual(put.map((call) => call.body.length), [4, 4, 2])
    assert.match(put[0].url, /partNumber=1/)
    assert.equal(put[0].headers['x-upos-auth'], 'auth-key')
    const pre = calls.find((call) => call.url.includes('/preupload?'))
    assert.match(pre.headers.cookie, /SESSDATA=test/)
    const finish = calls.find((call) => call.url.includes('uploadId=') && call.method === 'POST')
    assert.equal(JSON.parse(finish.body).parts.length, 3)
    assert.equal(calls.some((call) => call.method === 'PUT' && call.headers.cookie), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('投稿前置校验：标题/标签/转载/定时/未登录', async () => {
  assert.throws(() => normalizePublishFields({}), (err) => err.code === 'E_VIDEO')
  assert.throws(() => normalizePublishFields({ video: 'no-such-file', title: 't', tags: 'a' }), (err) => err.code === 'E_VIDEO_MISSING')
  const dir = mkdtempSync(join(tmpdir(), 'fish-bili-valid-'))
  try {
    const video = join(dir, 'v.mp4')
    writeFileSync(video, 'x')
    assert.throws(() => normalizePublishFields({ video, title: 't'.repeat(81), tags: 'a' }), (err) => err.code === 'E_TITLE_LEN')
    assert.throws(() => normalizePublishFields({ video, title: 't', tags: '' }), (err) => err.code === 'E_TAGS')
    assert.throws(() => normalizePublishFields({ video, title: 't', tags: 'a', copyright: 2 }), (err) => err.code === 'E_SOURCE')
    assert.throws(() => normalizePublishFields({ video, title: 't', tags: 'a', publish_at: 1700000000 }, 1700000000000), (err) => err.code === 'E_DTIME_SOON')
    const uploader = createBiliUploader({ cookie: '' })
    await assert.rejects(uploader.publish(normalizePublishFields({ video, title: 't', tags: 'a' })), (err) => err.code === 'NOT_LOGIN')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('bili_publish：先预览，审批拒绝不上传，allowed-once 才调用上传器', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fish-bili-publish-tool-'))
  const core = new FishCore({ dbPath: ':memory:' })
  try {
    core.createCharacter({ name: '小满', mbti: 'INFP' })
    const video = join(dir, 'clip.mp4')
    writeFileSync(video, 'fake-video-bytes')
    createBiliAuthStore(join(dir, 'bilibili-auth.json')).save('SESSDATA=x; bili_jct=y; buvid3=z', { mid: 1, uname: '测试号' })
    let uploaded = 0
    let requested = 0
    let outcome = 'rejected'
    const fakeClient = { canWrite: () => true, hasCookie: () => true, setCookie: () => {} }
    const fakeUploader = {
      publish: async () => { uploaded += 1; return { ok: true, bvid: 'BV1uploaded', aid: 1, cid: 2, readback: null } },
      readback: async () => ({ found: true, bvid: 'BV1uploaded' }),
    }
    const tools = createBilibiliToolDefinitions(core, {
      dataDir: dir,
      clientFactory: () => fakeClient,
      uploaderFactory: () => fakeUploader,
      approval: { request: async () => { requested += 1; return outcome } },
    })
    const publishTool = tools.find((tool) => tool.name === 'bili_publish')
    const exec = { agent: { id: 'test' }, callId: 'call_publish', signal: new AbortController().signal }
    const input = { action: 'upload', video, title: '测试投稿', tags: '生活,测试' }
    const preview = await publishTool.execute({ ...input, action: 'preview' }, exec)
    assert.equal(preview.ok, true)
    assert.equal(preview.preview.visibility, 'only_self')
    assert.equal(uploaded, 0)
    const rejected = await publishTool.execute(input, exec)
    assert.equal(rejected.code, 'NOT_APPROVED')
    assert.equal(uploaded, 0)
    assert.equal(requested, 1)
    outcome = 'allowed-once'
    const allowed = await publishTool.execute(input, exec)
    assert.equal(allowed.ok, true)
    assert.equal(allowed.bvid, 'BV1uploaded')
    assert.equal(uploaded, 1)
    assert.equal(requested, 2)
  } finally {
    core.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ASR 状态、canonical WAV 分块和 ASR 句子时间分配', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fish-asr-status-'))
  try {
    const speech = (phase) => ({ snapshot: () => ({
      providers: [{ id: 'sensevoice-local', name: 'SenseVoiceSmall (INT8)', location: 'host-local', preparation: { phase } }],
      selection: { providerId: 'auto', language: 'auto' },
    }) })
    const absent = getAsrStatus(dir, () => undefined)
    assert.equal(absent.ready, false)
    assert.ok(absent.missing.includes('voice_input_service'))
    const unprepared = getAsrStatus(dir, () => speech('unprepared'))
    assert.ok(unprepared.missing.includes('sensevoice_model'))
    assert.ok(unprepared.missing.includes('ffmpeg'))
    mkdirSync(join(dir, 'asr'), { recursive: true })
    writeFileSync(join(dir, 'asr', 'ffmpeg.exe'), 'fake')
    const ready = getAsrStatus(dir, () => speech('ready'))
    assert.equal(ready.ready, true)
    assert.deepEqual(ready.missing, [])

    const wav = makeWavChunk(Buffer.from([1, 2, 3, 4]), 0, 4)
    assert.equal(wav.length, 48)
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
    assert.equal(wav.readUInt32LE(4), 40)
    assert.equal(wav.readUInt32LE(24), 16000)
    assert.equal(wav.readUInt32LE(40), 4)
    assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4])

    const parts = splitAsrSentences('第一句。第二句！第三句', 0, 11)
    assert.equal(parts.length, 3)
    assert.equal(parts[0].text, '第一句。')
    assert.equal(parts[0].from, 0)
    assert.equal(parts[1].from, 4)
    assert.equal(parts[2].to, 11)
    assert.deepEqual(splitAsrSentences('', 0, 1), [])
    assert.deepEqual(splitAsrSentences('。', 0, 1), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('bili_asr setup：未获 allowed-once 不下载，批准后才安装并等待模型 ready', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fish-asr-tool-'))
  const core = new FishCore({ dbPath: ':memory:' })
  try {
    core.createCharacter({ name: '小满', mbti: 'INFP' })
    let phase = 'unprepared'
    const speech = { snapshot: () => ({
      providers: [{ id: 'sensevoice-local', name: 'SenseVoiceSmall (INT8)', location: 'host-local', preparation: { phase } }],
      selection: { providerId: 'auto', language: 'auto' },
    }) }
    let requested = 0
    let outcome = 'rejected'
    let installed = 0
    let prepared = 0
    const tools = createBilibiliToolDefinitions(core, {
      dataDir: dir,
      clientFactory: () => ({ canWrite: () => false, setCookie: () => {} }),
      getSpeechToText: () => speech,
      approval: { request: async () => { requested += 1; return outcome } },
      installFfmpegImpl: async () => {
        installed += 1
        mkdirSync(join(dir, 'asr'), { recursive: true })
        writeFileSync(join(dir, 'asr', 'ffmpeg.exe'), 'fake')
        return { ok: true }
      },
      prepareSenseVoiceImpl: async () => { prepared += 1; phase = 'ready'; return { phase: 'ready' } },
    })
    const asrTool = tools.find((tool) => tool.name === 'bili_asr')
    const exec = { agent: { id: 'test' }, callId: 'call_asr', signal: new AbortController().signal }
    const status = await asrTool.execute({ action: 'status' }, exec)
    assert.equal(status.ok, true)
    assert.equal(status.ready, false)

    const rejected = await asrTool.execute({ action: 'setup' }, exec)
    assert.equal(rejected.code, 'NOT_APPROVED')
    assert.equal(requested, 1)
    assert.equal(installed, 0)
    assert.equal(prepared, 0)

    outcome = 'allowed-once'
    const allowed = await asrTool.execute({ action: 'setup' }, exec)
    assert.equal(allowed.ready, true)
    assert.equal(requested, 2)
    assert.equal(installed, 1)
    assert.equal(prepared, 1)
    const again = await asrTool.execute({ action: 'setup' }, exec)
    assert.equal(again.ready, true)
    assert.equal(requested, 2)
  } finally {
    core.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('只读收件箱：未读数 / 回复 / @ / 私信会话 / 私信消息，都不调用写入或已读接口', async () => {
  const calls = []
  const replyEntry = {
    id: 9001, reply_time: 1700001000, counts: 1, is_multi: 0,
    user: { mid: 99, nickname: '读者' },
    item: {
      subject_id: 230253069, root_id: 172569828320, source_id: 308471064897, target_id: 302566739681,
      type: 'reply', business: '评论', title: '视频标题',
      source_content: '回复 @鱼 :新评论', target_reply_content: '我的原评论',
      uri: 'https://www.bilibili.com/video/BV1qh411P7dg',
    },
  }
  const atEntry = {
    id: 9002, at_time: 1700000900, user: { mid: 98, nickname: '朋友' },
    item: { subject_id: 230253069, source_id: 5, target_id: 6, type: 'reply', business: '评论', source_content: '@鱼 来看看', title: '标题', uri: 'https://www.bilibili.com/video/BV1qh411P7dg' },
  }
  const fakeFetch = async (url) => {
    const u = String(url)
    calls.push(u)
    if (u.includes('/x/web-interface/nav')) return jsonResponse({ code: 0, data: { isLogin: true, mid: 42, uname: '鱼' } })
    if (u.includes('/x/msgfeed/unread')) return jsonResponse({ code: 0, data: { reply: 2, at: 1, chat: 3, like: 9, up: 0 } })
    if (u.includes('/x/msgfeed/reply')) return jsonResponse({ code: 0, data: { cursor: { is_end: false, id: 1, time: 2 }, items: [replyEntry] } })
    if (u.includes('/x/msgfeed/at')) return jsonResponse({ code: 0, data: { cursor: { is_end: true }, items: [atEntry] } })
    if (u.includes('/session_svr/v1/session_svr/get_sessions')) return jsonResponse({ code: 0, data: { session_list: [{
      talker_id: 3546916375758894, account_info: { name: '朋友' }, unread_count: 2, is_follow: 1,
      last_msg: { msg_type: 1, timestamp: 1700000100, content: JSON.stringify({ content: '在吗' }) },
    }], has_more: 0 } })
    if (u.includes('/svr_sync/v1/svr_sync/fetch_session_msgs')) return jsonResponse({ code: 0, data: {
      messages: [
        { msg_seqno: '3', sender_uid: 42, msg_type: 1, timestamp: 1700000200, content: JSON.stringify({ content: '我发的' }) },
        { msg_seqno: '2', sender_uid: 99, msg_type: 1, timestamp: 1700000100, content: JSON.stringify({ content: '你好' }) },
      ], has_more: 1, min_seqno: '1', max_seqno: '3',
    } })
    throw new Error(`unexpected url ${u}`)
  }
  const client = createBiliClient({ cookie: COOKIE, fetchImpl: fakeFetch, minIntervalMs: 0, now: () => 1700000000000 })
  const counts = await client.inboxUnread()
  assert.equal(counts.ok, true)
  assert.equal(counts.counts.reply, 2)
  assert.equal(counts.counts.chat, 3)

  const replies = await client.inboxFeed('reply', { limit: 3 })
  assert.equal(replies.ok, true)
  assert.equal(replies.items[0].comment, '回复 @鱼 :新评论')
  assert.equal(replies.items[0].target, '我的原评论')
  assert.equal(replies.items[0].bvid, 'BV1qh411P7dg')
  assert.equal(replies.items[0].title, '视频标题')
  assert.equal(replies.items[0].user.nickname, '读者')
  const mentions = await client.inboxFeed('at', { limit: 2 })
  assert.equal(mentions.items[0].kind, 'at')
  assert.match(mentions.items[0].comment, /@鱼/)

  const sessions = await client.dmSessions()
  assert.equal(sessions.ok, true)
  assert.equal(sessions.items[0].talker_id, '3546916375758894')
  assert.equal(sessions.items[0].name, '朋友')
  assert.equal(sessions.items[0].unread_count, 2)
  assert.equal(sessions.items[0].last_text, '在吗')

  const messages = await client.dmMessages('3546916375758894')
  assert.equal(messages.ok, true)
  assert.equal(messages.items.length, 2)
  assert.equal(messages.items[0].text, '你好')
  assert.equal(messages.items[0].from_me, false)
  assert.equal(messages.items[1].from_me, true)
  assert.equal(calls.some((u) => /send_msg|update_ack|mark.*read/i.test(u)), false)
})
