/**
 * Local subtitle fallback: Bilibili audio -> ffmpeg PCM -> DSH local SenseVoice.
 *
 * Neither ffmpeg nor the model is shipped inside dsh-fish-core. The setup flow
 * downloads them into local caches only after a one-shot DSH approval.
 */
import { execFile } from 'node:child_process'
import { createWriteStream, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'

import { TRANSCRIPT_VERSION } from './bilibili-transcript.js'

const execFileAsync = promisify(execFile)
export const SENSEVOICE_PROVIDER_ID = 'sensevoice-local'
export const FFMPEG_PACKAGE = '@ffmpeg-installer/win32-x64'
export const MODEL_DOWNLOAD_BYTES = 239_233_841 + 315_894 + 1_807_522
const READY_PHASES = new Set(['ready', 'standby', 'waking'])
const BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36'

export class LocalAsrError extends Error {
  constructor(code, message, detail = undefined) {
    super(message)
    this.name = 'LocalAsrError'
    this.code = code
    this.detail = detail
  }
}

export function ffmpegFile(dataDir) {
  return join(dataDir, 'asr', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
}

export function hasFfmpeg(dataDir) {
  try {
    return statSync(ffmpegFile(dataDir)).isFile()
  } catch {
    return false
  }
}

/**
 * Inspect local readiness without downloading, spawning ffmpeg, or loading
 * any speech model. The returned object is safe to show to the model.
 */
export function getAsrStatus(dataDir, getSpeechToText) {
  let speech = null
  let error = null
  let snapshot = null
  try {
    speech = getSpeechToText?.()
    if (speech) snapshot = speech.snapshot()
  } catch (cause) {
    error = String(cause?.message ?? cause)
  }
  const provider = snapshot?.providers?.find((item) => item.id === SENSEVOICE_PROVIDER_ID) ?? null
  const preparation = provider?.preparation ?? null
  const phase = preparation?.phase ?? 'missing'
  const modelReady = Boolean(provider) && READY_PHASES.has(phase)
  const ffmpeg = hasFfmpeg(dataDir)
  const missing = []
  if (!speech) missing.push('voice_input_service')
  else if (!provider) missing.push('sensevoice_provider')
  else if (!modelReady) missing.push('sensevoice_model')
  if (!ffmpeg) missing.push('ffmpeg')
  const status = {
    ok: true,
    ready: missing.length === 0,
    missing,
    ffmpeg: { available: ffmpeg, path: ffmpegFile(dataDir) },
    sensevoice: {
      provider_id: SENSEVOICE_PROVIDER_ID,
      service_available: Boolean(speech),
      provider_available: Boolean(provider),
      phase,
    },
  }
  if (provider) {
    status.sensevoice.name = String(provider.name ?? '')
    status.sensevoice.location = String(provider.location ?? '')
    if (preparation && typeof preparation.completedBytes === 'number') {
      status.sensevoice.download_progress = {
        completed_bytes: preparation.completedBytes,
        total_bytes: Number(preparation.totalBytes) || null,
        resource: String(preparation.resource ?? ''),
      }
    }
    if (preparation?.phase === 'failed') status.sensevoice.error = String(preparation.message ?? '模型准备失败')
  }
  if (snapshot?.selection) {
    status.sensevoice.selected_provider = String(snapshot.selection.providerId ?? '')
    status.sensevoice.language = String(snapshot.selection.language ?? '')
  }
  if (error) status.sensevoice.error = error
  return status
}

/** Find the ffmpeg.exe inside the unpacked npm package. */
function findFfmpegFile(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      const found = findFfmpegFile(path)
      if (found) return found
    } else if (entry.name.toLowerCase() === 'ffmpeg.exe') {
      return path
    }
  }
  return null
}

/**
 * Download and unpack the small static ffmpeg distribution from npm.
 * The caller must obtain user consent before calling this function.
 */
export async function installFfmpeg(dataDir, { signal, fetchImpl = globalThis.fetch } = {}) {
  const target = ffmpegFile(dataDir)
  if (hasFfmpeg(dataDir)) return { ok: true, installed: false, path: target }
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new LocalAsrError('UNSUPPORTED_PLATFORM', '自动安装 ffmpeg 目前只支持 Windows x64；其它平台请手动安装 ffmpeg 后放到 dataDir/asr/ffmpeg')
  }
  const work = join(dataDir, 'asr', 'install-ffmpeg')
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })
  try {
    const metaResponse = await fetchImpl(`https://registry.npmjs.org/${encodeURIComponent(FFMPEG_PACKAGE)}/latest`, { signal })
    if (!metaResponse.ok) throw new LocalAsrError('FFMPEG_META', `npm 元数据读取失败 HTTP ${metaResponse.status}`)
    const meta = await metaResponse.json()
    const tarball = String(meta?.dist?.tarball ?? '')
    const expected = Number(meta?.dist?.unpackedSize) || 0
    if (!tarball) throw new LocalAsrError('FFMPEG_META', 'npm 没有返回 ffmpeg 包地址')
    const archive = join(work, 'ffmpeg.tgz')
    const response = await fetchImpl(tarball, { signal })
    if (!response.ok || !response.body) throw new LocalAsrError('FFMPEG_DOWNLOAD', `ffmpeg 下载失败 HTTP ${response.status}`)
    await pipeline(Readable.fromWeb(response.body), createWriteStream(archive), { signal })
    const extract = join(work, 'extract')
    mkdirSync(extract, { recursive: true })
    await execFileAsync('tar', ['-xzf', archive, '-C', extract], { windowsHide: true, signal, timeout: 120_000 })
    const ffmpeg = findFfmpegFile(extract)
    if (!ffmpeg) throw new LocalAsrError('FFMPEG_EXTRACT', '下载包中没有找到 ffmpeg.exe')
    mkdirSync(join(dataDir, 'asr'), { recursive: true })
    copyFileSync(ffmpeg, target)
    let version = ''
    try {
      const check = await execFileAsync(target, ['-version'], { windowsHide: true, timeout: 15_000 })
      version = String(check.stdout ?? '').split(/\r?\n/)[0].trim()
    } catch {
      // The file is usable enough to return even if the -version smoke failed.
    }
    return { ok: true, installed: true, path: target, version, package_bytes: expected }
  } catch (cause) {
    if (cause instanceof LocalAsrError) throw cause
    throw new LocalAsrError('FFMPEG_INSTALL', `安装 ffmpeg 失败：${String(cause?.message ?? cause)}`, cause)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/**
 * Start or join the managed DSH SenseVoice preparation and wait for a state in
 * which transcription can be admitted. Never calls fetch directly: the DSH
 * provider owns download source selection and SHA-256 verification.
 */
export async function prepareSenseVoice(speech, { signal, timeoutMs = 30 * 60_000, onProgress } = {}) {
  const provider = speech?.snapshot?.()?.providers?.find((item) => item.id === SENSEVOICE_PROVIDER_ID)
  if (!provider) throw new LocalAsrError('SENSEVOICE_PROVIDER', 'sensevoice-local 提供者未注册；请先启用 DSH Voice input 并重启')
  if (READY_PHASES.has(provider.preparation?.phase)) return provider.preparation
  speech.prepare(SENSEVOICE_PROVIDER_ID)
  const deadline = Date.now() + timeoutMs
  while (true) {
    signal?.throwIfAborted?.()
    const current = speech.snapshot().providers.find((item) => item.id === SENSEVOICE_PROVIDER_ID)
    const preparation = current?.preparation
    onProgress?.(preparation)
    if (preparation && READY_PHASES.has(preparation.phase)) return preparation
    if (preparation?.phase === 'failed') {
      throw new LocalAsrError('SENSEVOICE_PREPARE_FAILED', String(preparation.message ?? 'SenseVoice 模型准备失败'))
    }
    if (Date.now() > deadline) throw new LocalAsrError('SENSEVOICE_PREPARE_TIMEOUT', 'SenseVoice 模型仍在准备中，稍后用 status 再看')
    await waitOneSecond(signal)
  }
}

function waitOneSecond(signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const timer = setTimeout(done, 1000)
    function done() {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }
    function onAbort() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

/** Build a canonical 16 kHz mono PCM16 WAV for DSH's speech service. */
export function makeWavChunk(pcm, offset, length) {
  const out = Buffer.allocUnsafe(44 + length)
  out.write('RIFF', 0, 4, 'ascii')
  out.writeUInt32LE(36 + length, 4)
  out.write('WAVE', 8, 4, 'ascii')
  out.write('fmt ', 12, 4, 'ascii')
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(1, 22)
  out.writeUInt32LE(16000, 24)
  out.writeUInt32LE(32000, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36, 4, 'ascii')
  out.writeUInt32LE(length, 40)
  pcm.copy(out, 44, offset, offset + length)
  return out
}

export function splitAsrSentences(text, startSeconds, endSeconds) {
  const textValue = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!textValue) return []
  const pieces = (textValue.match(/[^。！？!?；;]+[。！？!?；;]*/g) ?? [textValue])
    .map((piece) => piece.trim())
    .filter((piece) => /[\p{L}\p{N}]/u.test(piece))
  if (!pieces.length) return []
  const totalLength = pieces.reduce((sum, piece) => sum + piece.length, 0) || 1
  const start = Number(startSeconds) || 0
  const end = Math.max(start, Number(endSeconds) || start)
  let used = 0
  return pieces.map((text) => {
    const from = start + ((end - start) * used) / totalLength
    used += text.length
    const to = start + ((end - start) * used) / totalLength
    return { from, to, text }
  })
}

/**
 * Convert a downloaded m4s audio with ffmpeg, then transcribe 90-second WAV
 * chunks through the explicitly selected local SenseVoice provider.
 */
export async function transcribeAudioWithSenseVoice({
  speech, ffmpegPath, audioPath, workDir, signal, language = 'auto', onProgress,
}) {
  const pcmPath = join(workDir, 'audio.pcm')
  await execFileAsync(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-i', audioPath, '-vn', '-sn', '-dn', '-ac', '1', '-ar', '16000',
    '-c:a', 'pcm_s16le', '-f', 's16le', pcmPath,
  ], { windowsHide: true, signal, timeout: 300_000 })
  const pcm = readFileSync(pcmPath)
  const bytesPerSecond = 32000
  const totalBytes = pcm.length - (pcm.length % 2)
  const totalSeconds = totalBytes / bytesPerSecond
  if (!totalSeconds) throw new LocalAsrError('NO_AUDIO', '音频里没有可转写的 PCM 数据')

  const chunkSeconds = 90
  const segments = []
  let offset = 0
  while (offset + 2 <= totalBytes) {
    signal?.throwIfAborted?.()
    const length = Math.min(chunkSeconds * bytesPerSecond, totalBytes - offset)
    const wav = makeWavChunk(pcm, offset, length)
    const spec = speech.resolve({
      audio: new Uint8Array(wav.buffer, wav.byteOffset, wav.byteLength),
      providerId: SENSEVOICE_PROVIDER_ID,
      language,
    })
    const result = await speech.transcribe(spec, signal)
    const text = String(result?.text ?? '').trim()
    const start = offset / bytesPerSecond
    const end = start + (Number(result?.audioSeconds) > 0 ? Number(result.audioSeconds) : length / bytesPerSecond)
    if (text) segments.push(...splitAsrSentences(text, start, end))
    offset += length
    onProgress?.({ completedSeconds: offset / bytesPerSecond, totalSeconds })
  }
  return { segments, audioSeconds: totalSeconds }
}

async function downloadAudio(urls, filePath, signal, fetchImpl) {
  let lastMessage = ''
  for (const url of urls) {
    if (signal?.aborted) throw signal.reason
    try {
      const response = await fetchImpl(url, {
        headers: { 'user-agent': BILI_UA, referer: 'https://www.bilibili.com/' },
        signal,
      })
      if (!response.ok || !response.body) {
        lastMessage = `HTTP ${response.status}`
        await response.body?.cancel?.().catch(() => {})
        continue
      }
      await pipeline(Readable.fromWeb(response.body), createWriteStream(filePath), { signal })
      return { ok: true, bytes: statSync(filePath).size }
    } catch (cause) {
      if (signal?.aborted) throw cause
      lastMessage = String(cause?.message ?? cause)
    }
  }
  throw new LocalAsrError('AUDIO_DOWNLOAD', `音频下载失败：${lastMessage || '没有可用的音频地址'}`)
}

/**
 * Download only the lowest-bitrate DASH audio track, convert it to PCM and
 * produce a normal transcript cache record. Cookies never reach the CDN fetch.
 */
export async function transcribeBilibiliAudio({
  client, bvid, cid, title, duration, getSpeechToText, dataDir,
  signal, fetchImpl = globalThis.fetch, onProgress,
}) {
  if (!hasFfmpeg(dataDir)) {
    return { ok: false, code: 'ASR_UNREADY', message: '没有本地 ffmpeg。先征得主人同意并运行 bili_asr action=setup。' }
  }
  const speech = getSpeechToText?.()
  const provider = speech?.snapshot?.()?.providers?.find((item) => item.id === SENSEVOICE_PROVIDER_ID)
  if (!provider) {
    return { ok: false, code: 'ASR_UNREADY', message: 'DSH Voice input / speechToText 尚未加载；请启用 Voice input 并重启 DSH 后完成 setup。' }
  }
  if (!READY_PHASES.has(provider.preparation?.phase)) {
    return { ok: false, code: 'ASR_UNREADY', message: `SenseVoice 还没准备好（phase=${provider.preparation?.phase ?? 'missing'}）。先运行 bili_asr action=setup。` }
  }
  const streams = await client.audioStreams(bvid, cid)
  if (!streams.ok) return { ok: false, code: streams.code, message: streams.message }
  const urls = []
  for (const audio of streams.audio) for (const url of audio.urls) if (!urls.includes(url)) urls.push(url)
  // Keep scratch files under dataDir: the ffmpeg child can be restricted from
  // writing the OS temp directory by the host process policy.
  mkdirSync(join(dataDir, 'asr'), { recursive: true })
  const workDir = mkdtempSync(join(dataDir, 'asr', 'tmp-'))
  try {
    const audioPath = join(workDir, 'audio.m4s')
    onProgress?.({ stage: 'download-audio' })
    await downloadAudio(urls, audioPath, signal, fetchImpl)
    onProgress?.({ stage: 'convert-audio' })
    const result = await transcribeAudioWithSenseVoice({
      speech, ffmpegPath: ffmpegFile(dataDir), audioPath, workDir, signal, onProgress,
    })
    const chars = result.segments.reduce((sum, segment) => sum + segment.text.length, 0)
    return {
      ok: true,
      record: {
        version: TRANSCRIPT_VERSION,
        bvid,
        cid: Number(cid) || 0,
        title,
        duration: Number(duration) || result.audioSeconds,
        track: { lan: 'zh', lanDoc: '本地 SenseVoice 转写', ai: true },
        source: 'local-asr',
        fetchedAt: new Date().toISOString(),
        chars,
        segments: result.segments,
      },
    }
  } catch (cause) {
    if (signal?.aborted) throw cause
    return { ok: false, code: cause?.code ?? 'ASR_FAILED', message: String(cause?.message ?? cause) }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}
