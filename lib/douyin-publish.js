// Self-built Douyin upload entry. It reuses the MIT-licensed dsh-douyin-publish
// pipeline (vendored) but drives the visible Edge profile over CDP instead of
// the old, incompatible plugin service.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { validateInput, effectiveOptions, renderResult } from './vendor/douyin-publish/lib/plan.js'
import { uploadVideo } from './vendor/douyin-publish/lib/pipeline.js'

const CDP_URL = process.env.DOUYIN_PUBLISH_CDP_URL || 'http://127.0.0.1:9229'
const PROFILE_DIR = path.join(os.homedir(), '.dsh', 'douyin-publish-edge')
let preparedDouyin = null
const objectOutput = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

export function normalizeDouyinTopics(value) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(/[,，、\s]+/)
  return [...new Set(raw.map(item => String(item).trim().replace(/^#+/, '')).filter(Boolean).map(item => `#${item}`))]
}

// 抖音只有“作品描述”一个编辑框；话题其实是描述的一部分。
// Merge them before calling the vendored pipeline so a later fill cannot erase
// the description (the original bug: topic fill replaced the whole editor).
export function mergeDouyinDescription(description, topics) {
  const text = String(description ?? '').trim()
  const tags = normalizeDouyinTopics(topics).filter(tag => !text.includes(tag))
  return { description: [text, ...tags].filter(Boolean).join(' '), topics: '' }
}

function edgePath() {
  const candidates = [
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean)
  return candidates.find(candidate => fs.existsSync(candidate))
}
async function cdpAlive() {
  try {
    const r = await fetch(CDP_URL + '/json/version', { signal: AbortSignal.timeout(1200) })
    return r.ok
  } catch { return false }
}
async function ensureVisibleEdge() {
  if (await cdpAlive()) return
  const edge = edgePath()
  if (!edge) throw new Error('没有找到 Microsoft Edge，无法启动可见的发布窗口。')
  fs.mkdirSync(PROFILE_DIR, { recursive: true })
  const child = spawn(edge, [
    '--remote-debugging-port=9229', `--user-data-dir=${PROFILE_DIR}`, '--no-first-run',
    '--no-default-browser-check', '--disable-background-mode', 'https://creator.douyin.com/',
  ], { detached: true, stdio: 'ignore' })
  child.unref()
  for (let i = 0; i < 30; i++) {
    await new Promise(resolve => setTimeout(resolve, 500))
    if (await cdpAlive()) return
  }
  throw new Error('可见 Edge 没有成功打开发布窗口（CDP 9229 未就绪）。')
}
function loadPlaywright() {
  const manifest = path.join(process.env.DSH_HOME || path.join(os.homedir(), 'DSHData', 'home'),
    'profiles', 'desktop', 'node_modules', 'dsh-douyin-browser-local', 'package.json')
  try {
    const req = createRequire(manifest)
    return req('playwright-core')
  } catch (error) {
    throw new Error(`找不到 playwright-core（自建发布需要它）：${error.message}`)
  }
}
function locatorFor(page, target) {
  if (!target || typeof target.value !== 'string') throw new TypeError('发布控件定位无效。')
  if (target.by === 'css') return page.locator(target.value)
  if (target.by === 'xpath') return page.locator('xpath=' + target.value)
  if (target.by === 'text') return page.getByText(target.value, { exact: true })
  throw new TypeError(`不支持的定位方式：${target.by}`)
}
async function visibleLocator(page, target) {
  let locator = locatorFor(page, target)
  let count = await locator.count()
  if (count === 0 && target.by === 'text') {
    locator = page.getByText(target.value)
    count = await locator.count()
  }
  for (let i = 0; i < count; i++) {
    const item = locator.nth(i)
    if (await item.isVisible().catch(() => false)) return item
  }
  throw new Error(`没找到可见的页面控件：${target.by}=${target.value}`)
}
function playwrightBrowser(browser) {
  const context = browser.contexts()[0]
  if (!context) throw new Error('可见 Edge 下没有可用的浏览器上下文。')
  const creatorPage = () => context.pages().find(p => !p.isClosed() && p.url().includes('creator.douyin.com'))
    || context.pages().find(p => !p.isClosed())
  return {
    async open(_key) {
      const page = creatorPage() || await context.newPage()
      await page.bringToFront().catch(() => {})
      return { page }
    },
    async openUrl(session, { url }, signal) {
      signal?.throwIfAborted?.()
      // The user may already be on the upload page after a previous slow load.
      // Do not navigate (and restart the 30s ready wait) if the control is ready.
      if (session.page.url().split('?')[0] === url && await session.page.locator('input[type=file]').count().catch(() => 0) > 0) {
        return
      }
      await session.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
      // After a long idle the first creator-page load can take >30s. Give the
      // file control time to attach before the vendored pipeline's own 30s wait.
      await session.page.waitForSelector('input[type=file]', { state: 'attached', timeout: 120_000 }).catch(() => {})
    },
    async execute(session, { script, args }, signal) {
      signal?.throwIfAborted?.()
      // The vendored pipeline passes script bodies that start with `return ...`.
      // Playwright treats a bare string as an expression, so wrap it in an IIFE.
      const wrapped = `(async (args) => { ${script}\n })(${JSON.stringify(args ?? null)})`
      const value = await session.page.evaluate(wrapped)
      return { ok: true, value }
    },
    async click(session, { target }, signal) {
      signal?.throwIfAborted?.()
      const locator = await visibleLocator(session.page, target)
      try {
        await locator.click({ timeout: 3_000 })
      } catch (error) {
        // Douyin's customer-service container can stay as an empty full-screen
        // fixed layer (z-index 10000) over the real 发布 button. Playwright
        // refuses the click; the button itself is still enabled, so invoke
        // its native click handler after the actionability check fails.
        const clicked = await locator.evaluate(el => {
          if (el.disabled) return false
          el.click()
          return true
        })
        if (!clicked) throw error
      }
      return { ok: true }
    },
    async type(session, { text, target }, signal) {
      signal?.throwIfAborted?.()
      if (target) {
        const locator = await visibleLocator(session.page, target)
        await locator.focus()
        await locator.evaluate(el => {
          if (el.isContentEditable) {
            const range = document.createRange()
            range.selectNodeContents(el)
            range.collapse(false)
            const selection = getSelection()
            selection.removeAllRanges()
            selection.addRange(range)
          } else if (typeof el.setSelectionRange === 'function') {
            try { el.setSelectionRange(el.value.length, el.value.length) } catch { /* some inputs reject selection */ }
          }
        })
        await session.page.keyboard.insertText(text)
      } else {
        await session.page.keyboard.insertText(text)
      }
      return { ok: true }
    },
    async setValue(session, { target, value }, signal) {
      signal?.throwIfAborted?.()
      await (await visibleLocator(session.page, target)).fill(String(value), { timeout: 5000 })
      return { ok: true }
    },
    async clearField(session, { target }, signal) {
      signal?.throwIfAborted?.()
      await (await visibleLocator(session.page, target)).fill('', { timeout: 5000 })
      return { ok: true }
    },
    async key(session, { key }, signal) {
      signal?.throwIfAborted?.()
      await session.page.keyboard.press(key)
      return { ok: true }
    },
  }
}
async function withPublishBrowser(run) {
  await ensureVisibleEdge()
  const { chromium } = loadPlaywright()
  const browser = await chromium.connectOverCDP(CDP_URL)
  try {
    return await run(playwrightBrowser(browser))
  } finally {
    await browser.close().catch(() => {})
  }
}

async function inspectAfterPublish() {
  return await withPublishBrowser(async browser => {
    const session = await browser.open('douyin-publish-aftermath')
    let text = ''
    let sms = false
    for (let i = 0; i < 16; i++) {
      await session.page.waitForTimeout(500)
      text = await session.page.locator('body').innerText()
      if (text.includes('接收短信验证码') || text.includes('请输入当前手机号')) { sms = true; break }
      if ((text.includes('作品 (') || text.includes('作品(')) && text.includes('内容管理')) break
    }
    if (sms) {
      let smsRequested = false
      try {
        const getCode = session.page.getByText('获取验证码', { exact: true }).first()
        if (await getCode.count()) {
          await getCode.evaluate(el => el.click())
          smsRequested = true
        }
      } catch { /* the user can still press it in the visible window */ }
      return { needsSmsVerification: true, smsRequested }
    }
    return { needsSmsVerification: false }
  })
}

export function createDouyinPublishTool(ctx) {
  return {
    name: 'fish_douyin_upload',
    description: '自建抖音发布：用本机可见 Edge 的已登录创作者中心上传本地视频。默认 mode=draft（填好表单停在发布前）、visibility=private。普通“发个视频/发抖音/投稿”必须先走 draft 停审；只有用户在本条消息明确说“直接发布/不用停下审核/跳过确认直接发”才可用 mode=publish + userConfirmed:true 直接点击发布。只支持抖音。',
    output: objectOutput,
    parameters: {
      type: 'object',
      properties: {
        videoPath: { type: 'string', description: '本地视频绝对路径' },
        videoFileName: { type: 'string', description: '表单里的视频文件名；若提供，会与 videoPath 的最后一段核对。' },
        title: { type: 'string', description: '作品标题（可省略）' },
        description: { type: 'string', description: '作品简介文案（可省略）；抖音的简介和话题共用同一个描述框，工具会把话题接在后面。' },
        topics: { type: 'string', description: '逗号或空格分隔的话题（可省略）；工具会把它接在简介末尾，不会覆盖简介。' },
        visibility: { type: 'string', enum: ['private', 'friends', 'public'] },
        mode: { type: 'string', enum: ['draft', 'publish'] },
        coverTime: { type: 'number' },
        timeoutSec: { type: 'number' },
        userConfirmed: { type: 'boolean', description: '仅当用户本次消息明确说“直接发布/不用停下审核/跳过确认直接发”时传 true；说“发个视频/发抖音/投稿”或“发吧”都不算，传 false，先 draft 停在发布前。' },
      },
      required: ['videoPath'],
      additionalProperties: false,
    },
    async execute(args, exec = {}) {
      preparedDouyin = null
      const input = { ...args, platform: 'douyin', mode: args.mode || 'draft', visibility: args.visibility || 'private' }
      const merged = mergeDouyinDescription(args.description, args.topics)
      input.description = merged.description
      input.topics = merged.topics
      if (args.videoFileName && args.videoFileName.trim() !== path.basename(args.videoPath)) {
        return { ok: false, error: `视频文件名与视频文件路径不一致：${args.videoFileName} ≠ ${path.basename(args.videoPath)}` }
      }
      const errors = validateInput(input)
      if (errors.length) return { ok: false, error: errors.join('；') }
      if (args.userConfirmed !== true && exec.agent && ctx.approval?.request) {
        const approvalAbort = new AbortController()
        const approvalTimer = setTimeout(() => approvalAbort.abort(), 120_000)
        let outcome
        try {
          outcome = await ctx.approval.request({
            agent: exec.agent, toolName: 'fish_douyin_upload', callId: exec.callId,
            signal: exec.signal ? AbortSignal.any([exec.signal, approvalAbort.signal]) : approvalAbort.signal,
            reason: `抖音${input.mode === 'publish' ? '发布' : '上传到发布前'}｜${path.basename(input.videoPath)}｜${input.title || '(未填标题)'}｜${input.visibility}`,
          })
        } catch (error) {
          if (approvalAbort.signal.aborted) return { ok: false, error: '等待审批超过 120 秒，已取消，未操作页面。' }
          throw error
        } finally { clearTimeout(approvalTimer) }
        if (approvalAbort.signal.aborted || outcome === 'cancelled') return { ok: false, error: '等待审批超过 120 秒，已取消，未操作页面。' }
        if (outcome !== 'allowed-once') return { ok: false, error: '主人没有批准本次抖音上传，未操作页面。' }
      } else if (args.userConfirmed !== true) {
        return { ok: false, error: '没有可用的 DSH 审批服务，未操作页面。' }
      }
      let result
      try {
        result = await withPublishBrowser(browser => uploadVideo(input, { browser, signal: exec.signal }))
      } catch (error) {
        return { ok: false, error: `自建发布通道出错：${error?.message || error}` }
      }
      const response = { ok: result?.ok === true, result, summary: renderResult(result, 'douyin'), options: effectiveOptions(input) }
      if (result?.ok === true && result.published === true) {
        try {
          const aftermath = await inspectAfterPublish()
          if (aftermath.needsSmsVerification) {
            response.needsSmsVerification = true
            response.next = aftermath.smsRequested
              ? '抖音要求短信验证，已替用户点过「获取验证码」。请让用户把收到的验证码发来，然后调用 fish_douyin_verify_sms。'
              : '抖音要求短信验证。请让用户把收到的验证码发来，然后调用 fish_douyin_verify_sms（若还没发码，可先点页面上的获取验证码）。'
          } else {
            response.needsSmsVerification = false
          }
        } catch { /* returning the upload receipt without claiming platform confirmation */ }
      } else if (result?.ok === true && result.mode === 'draft') {
        preparedDouyin = {
          pageUrl: result.pageUrl, title: result.title, description: result.description,
          visibility: result.visibility, coverTime: result.coverTime,
        }
        response.awaitingUserConfirmation = true
        response.next = '已上传并填好，停在发布前。请把标题/简介/可见性/封面摘要告诉用户，然后问：“已完成，是否需要我自动发布？” 用户回复“现在发/帮我点发布”才调用 fish_douyin_confirm_publish；回复“待机/我自己看”就什么也不做。'
      }
      return response
    },
  }
}

export function createDouyinConfirmPublishTool() {
  return {
    name: 'fish_douyin_confirm_publish',
    description: '抖音待审稿确认后点击当前编辑页的「发布」。只在用户明确回复“现在发 / 帮我点发布 / 确认发布”时调用；没有 fish_douyin_upload(mode=draft) 准备好的待审稿时必须拒绝。待机会不调用这个工具。',
    output: objectOutput,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute() {
      if (!preparedDouyin) return { ok: false, error: '没有待确认的抖音编辑页（先用 fish_douyin_upload 的 mode=draft 上传并停下）。未操作页面。' }
      try {
        const clicked = await withPublishBrowser(async browser => {
          const session = await browser.open('douyin-confirm-publish')
          const page = session.page
          if (!page.url().includes('/creator-micro/content/post/video')) return { ok: false, error: '当前页面不是抖音视频编辑页，未点发布。' }
          const titleInput = page.locator('input[placeholder*="作品标题"]').first()
          const title = await titleInput.inputValue().catch(() => '')
          if (!title.trim()) return { ok: false, error: '当前编辑页没有标题/表单不在编辑状态，未点发布。' }
          if (preparedDouyin.title && title.trim() !== String(preparedDouyin.title).trim()) {
            return { ok: false, error: '当前编辑页的标题与待审稿不一致，未点发布。' }
          }
          await browser.click(session, { target: { by: 'text', value: '发布' } })
          return { ok: true, clicked: true }
        })
        if (!clicked.ok) return clicked
        preparedDouyin = null
        const response = { ok: true, published: true, clicked: true }
        try {
          const aftermath = await inspectAfterPublish()
          if (aftermath.needsSmsVerification) {
            response.needsSmsVerification = true
            response.next = aftermath.smsRequested
              ? '抖音要求短信验证，已替用户点过「获取验证码」。请让用户把收到的验证码发来，然后调用 fish_douyin_verify_sms。'
              : '抖音要求短信验证。请让用户把收到的验证码发来，然后调用 fish_douyin_verify_sms。'
          } else response.needsSmsVerification = false
        } catch { /* clicked receipt does not prove platform confirmation */ }
        return response
      } catch (error) {
        return { ok: false, error: `抖音确认发布出错：${error?.message || error}` }
      }
    },
  }
}

export function createDouyinVerifySmsTool() {
  return {
    name: 'fish_douyin_verify_sms',
    description: '把用户亲自发来的抖音短信验证码填入已打开的「接收短信验证码」弹窗并点验证，然后重载内容管理页回读。只能填写用户本人提供的验证码，不猜、不重复尝试。',
    output: objectOutput,
    parameters: {
      type: 'object',
      properties: { code: { type: 'string', minLength: 4, maxLength: 8, description: '用户本人发来的 4-8 位数字验证码' } },
      required: ['code'], additionalProperties: false,
    },
    async execute(args) {
      const code = String(args.code || '').replace(/\s+/g, '')
      if (!/^\d{4,8}$/.test(code)) return { ok: false, error: '验证码应为 4-8 位数字。' }
      try {
        return await withPublishBrowser(async browser => {
          const session = await browser.open('douyin-verify-sms')
          const page = session.page
          const text = await page.locator('body').innerText()
          if (!text.includes('接收短信验证码') && !text.includes('请输入当前手机号')) {
            return { ok: false, error: '当前页面没有抖音短信验证弹窗；可能已验证或已过期。' }
          }
          const input = page.locator('input[placeholder*="验证码"]').first()
          if (!(await input.count())) return { ok: false, error: '没找到验证码输入框，未提交。' }
          await input.fill(code)
          const verifyButton = page.getByRole('button', { name: '验证', exact: true }).first()
          if (!(await verifyButton.count())) return { ok: false, error: '没找到「验证」按钮，未提交。' }
          await verifyButton.evaluate(el => el.click())
          await page.waitForTimeout(2000)
          const after = await page.locator('body').innerText()
          if (after.includes('接收短信验证码')) {
            return { ok: false, submitted: true, error: '已提交验证码，但页面仍显示短信验证弹窗（可能验证码错误或尚未完成）。', text: after.slice(0, 400) }
          }
          await page.goto('https://creator.douyin.com/creator-micro/content/manage?enter_from=publish', { waitUntil: 'domcontentloaded' })
          await page.waitForTimeout(2000)
          const listText = await page.locator('body').innerText()
          return { ok: true, submitted: true, pageUrl: page.url(), contentShowsOneWork: /作品\s*\(\d+\)/.test(listText), text: listText.slice(0, 800) }
        })
      } catch (error) {
        return { ok: false, error: `抖音验证流程出错：${error?.message || error}` }
      }
    },
  }
}
