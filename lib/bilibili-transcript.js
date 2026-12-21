import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const TRANSCRIPT_VERSION = 1

export function formatTime(seconds) {
  const n = Math.max(0, Math.floor(Number(seconds) || 0))
  const h = Math.floor(n / 3600)
  const m = Math.floor((n % 3600) / 60)
  const s = n % 60
  const pad = (x) => String(x).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

export function createTranscriptCache(cacheDir) {
  const pathFor = (bvid) => join(cacheDir, `${String(bvid)}.json`)
  return {
    read(bvid) {
      try {
        const record = JSON.parse(readFileSync(pathFor(bvid), 'utf8'))
        if (record?.version !== TRANSCRIPT_VERSION || !Array.isArray(record.segments)) return null
        return record
      } catch {
        return null
      }
    },
    write(record) {
      mkdirSync(cacheDir, { recursive: true })
      const target = pathFor(record.bvid)
      const tmp = `${target}.tmp`
      writeFileSync(tmp, JSON.stringify(record), 'utf8')
      renameSync(tmp, target)
      return record
    },
  }
}

export function transcriptSummary(record) {
  return {
    segments: record.segments.length,
    chars: record.chars,
    language: record.track?.lanDoc || record.track?.lan || '',
    ai: Boolean(record.track?.ai),
    source: record.source === 'local-asr' ? 'local-asr' : 'bilibili-subtitle',
    fetched_at: record.fetchedAt,
  }
}

function searchTerms(query) {
  const text = String(query ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const terms = new Set()
  const stop = new Set(['怎么', '如何', '什么', '为什么', '哪些', '这个', '那个', '视频', '一下', '可以', '有没有', '里面', '讲了', '说说', '看看', '怎样'])
  for (const word of text.split(/\s+/).filter(Boolean)) {
    terms.add(word)
    if (word.length >= 2 && /[\u3400-\u9fff]/.test(word)) {
      for (let i = 0; i < word.length - 1; i += 1) terms.add(word.slice(i, i + 2))
    }
  }
  return [...terms].filter((term) => term.length >= 2 && !stop.has(term))
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0
  let count = 0
  let from = 0
  while ((from = haystack.indexOf(needle, from)) !== -1) {
    count += 1
    from += needle.length
  }
  return count
}

function withTime(segment) {
  return { from: segment.from, to: segment.to, time: formatTime(segment.from), text: segment.text }
}

/** Search the cached transcript and return small, timestamped context windows. */
export function searchTranscript(record, query, { maxChars = 6000, maxHits = 5 } = {}) {
  const original = String(query ?? '').trim()
  if (!original) return { items: [], returnedChars: 0, truncated: false, hits: 0 }
  const terms = searchTerms(original)
  if (!terms.length) return { items: [], returnedChars: 0, truncated: false, hits: 0 }
  const phrase = original.toLowerCase().replace(/\s+/g, '')
  const hits = []
  for (let i = 0; i < record.segments.length; i += 1) {
    const text = record.segments[i].text.toLowerCase()
    let score = text.replace(/\s+/g, '').includes(phrase) ? 20 : 0
    for (const term of terms) score += countOccurrences(text, term) * (term.length >= 2 ? 2 : 1)
    if (score > 0) hits.push({ i, score })
  }
  hits.sort((a, b) => b.score - a.score || a.i - b.i)

  const picked = new Set()
  let chars = 0
  let truncated = false
  for (const hit of hits) {
    if (picked.has(hit.i)) continue
    const around = [hit.i - 1, hit.i, hit.i + 1]
      .filter((i) => i >= 0 && i < record.segments.length && !picked.has(i))
      .map((i) => record.segments[i])
    const extra = around.reduce((sum, segment) => sum + segment.text.length, 0)
    if (chars + extra > maxChars) {
      if (picked.size === 0) {
        truncated = true
        for (const segment of around) {
          if (chars + segment.text.length > maxChars && chars > 0) break
          picked.add(record.segments.indexOf(segment))
          chars += segment.text.length
        }
      }
      break
    }
    for (const segment of around) picked.add(record.segments.indexOf(segment))
    chars += extra
    if (picked.size >= maxHits * 3) break
  }
  return {
    items: [...picked].sort((a, b) => a - b).map((i) => withTime(record.segments[i])),
    returnedChars: chars,
    truncated,
    hits: hits.length,
  }
}

/** Return a time range (or the start) of the transcript, bounded by maxChars. */
export function sliceTranscript(record, { startSeconds = 0, endSeconds = Infinity, maxChars = 6000 } = {}) {
  const start = Math.max(0, Number(startSeconds) || 0)
  const end = Number.isFinite(Number(endSeconds)) && Number(endSeconds) > start ? Number(endSeconds) : Infinity
  let chars = 0
  let stopped = false
  const items = []
  for (const segment of record.segments) {
    if (segment.from < start || segment.from >= end) continue
    if (chars + segment.text.length > maxChars) {
      if (items.length === 0 && segment.text.length > maxChars) {
        items.push({ ...withTime(segment), text: segment.text.slice(0, maxChars) })
        chars = maxChars
      }
      stopped = true
      break
    }
    items.push(withTime(segment))
    chars += segment.text.length
  }
  const last = items[items.length - 1]
  return {
    items,
    returnedChars: chars,
    truncated: stopped,
    nextStartSeconds: stopped && last ? Math.max(last.from + 1, Math.floor(last.to)) : null,
  }
}
