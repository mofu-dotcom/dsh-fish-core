// Bilibili's visible creator-center workflow: upload in the real web page,
// fill the editing form, then stop for the owner to review before submitting.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

const CDP_URL = process.env.BILI_PUBLISH_CDP_URL || process.env.DOUYIN_PUBLISH_CDP_URL || 'http://127.0.0.1:9229'
const PROFILE_DIR = path.join(os.homedir(), '.dsh', 'douyin-publish-edge')
const UPLOAD_URL = 'https://member.bilibili.com/platform/upload/video/frame'
const objectOutput = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}
let preparedBilibili = null

function loadPlaywright() {
  const manifest = path.join(process.env.DSH_HOME || path.join(os.homedir(), 'DSHData', 'home'),
    'profiles', 'desktop', 'node_modules', 'dsh-douyin-browser-local', 'package.json')
  try { return createRequire(manifest)('playwright-core') } catch (error) {
    throw new Error(`找不到 playwright-core（B站网页发布需要它）：${error.message}`)
  }
}
async function cdpAlive() {
  try { return (await fetch(CDP_URL + '/json/version', { signal: AbortSignal.timeout(1200) })).ok } catch { return false }
}
async function ensureVisibleEdge() {
  if (await cdpAlive()) return
  const candidates = [
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean)
  const edge = candidates.find(x => fs.existsSync(x))
  if (!edge) throw new Error('没有找到 Microsoft Edge，无法打开 B站发布窗口。')
  fs.mkdirSync(PROFILE_DIR, { recursive: true })
  spawn(edge, ['--remote-debugging-port=9229', `--user-data-dir=${PROFILE_DIR}`, '--no-first-run',
    '--no-default-browser-check', '--disable-background-mode', UPLOAD_URL], { detached: true, stdio: 'ignore' }).unref()
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 500))
    if (await cdpAlive()) return
  }
  throw new Error('可见 Edge 没有成功打开（CDP 9229 未就绪）。')
}
function cookiesFromAuth(dataDir) {
  if (!dataDir) return []
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(dataDir, 'bilibili-auth.json'), 'utf8'))
    return String(auth.cookie || '').split(';').map(s => s.trim()).filter(Boolean).map(pair => {
      const i = pair.indexOf('=')
      return i < 1 ? null : { name: pair.slice(0, i), value: pair.slice(i + 1), domain: '.bilibili.com', path: '/', secure: true }
    }).filter(Boolean)
  } catch { return [] }
}
async function bodyText(page) { return await page.locator('body').innerText() }
async function waitFor( page, predicate, timeoutMs = 120000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await predicate(await bodyText(page))) return true
    await page.waitForTimeout(500)
  }
  return false
}
async function setFileViaCdp(page, videoPath) {
  const client = await page.context().newCDPSession(page)
  const { root } = await client.send('DOM.getDocument', { depth: 0 })
  const { nodeId } = await client.send('DOM.querySelector', {
    nodeId: root.nodeId, selector: 'input[type=file][accept*=".mp4"]',
  })
  if (!nodeId) throw new Error('没找到 B站上传控件（input[type=file]）。')
  // Playwright's setInputFiles refuses >50MB over connectOverCDP. The CDP
  // command asks the local browser to read the local file directly.
  await client.send('DOM.setFileInputFiles', { files: [videoPath], nodeId })
}
async function readTags(page) {
  return await page.locator('.label-item-v2-content').allInnerTexts()
}
async function removeTags(page) {
  for (let i = 0; i < 20; i++) {
    const close = page.locator('.label-item-v2-container .close').first()
    if (!(await close.count())) break
    await close.click({ timeout: 3000 }).catch(() => {})
    await page.waitForTimeout(400)
  }
}
async function addTag(page, tag) {
  const input = page.locator('input[placeholder*="按回车键"]:visible').first()
  if (!(await input.count())) throw new Error('没找到 B站标签输入框。')
  let tryTag = tag
  for (let i = 0; i < 2; i++) {
    await input.fill(tryTag)
    await input.press('Enter')
    await page.waitForTimeout(700)
    if ((await readTags(page)).some(t => t.toLowerCase() === tag.toLowerCase())) return tryTag
    if (tag.toLowerCase() === 'deepseek') tryTag = 'DeepSeek'
    else break
  }
  throw new Error(`B站标签「${tag}」没有被页面接受（可能需要换个写法）。`)
}
async function setVisibility(page, visibility) {
  const wanted = visibility === 'private' ? '仅自己可见' : '公开可见'
  const more = page.getByText(/更多设置/).first()
  if (await more.count()) await more.evaluate(el => el.click()).catch(() => {})
  await page.waitForTimeout(500)
  const radio = page.locator('.check-radio-v2-name').filter({ hasText: wanted }).first()
  if (!(await radio.count())) throw new Error(`没找到 B站可见范围「${wanted}」。`)
  const checked = await radio.evaluate(el => el.previousElementSibling?.className.includes('checked'))
  if (!checked) await radio.evaluate(el => el.click())
  await page.waitForTimeout(200)
  const after = await radio.evaluate(el => el.previousElementSibling?.className.includes('checked'))
  if (!after) throw new Error(`B站可见范围「${wanted}」没有选中。`)
  return wanted
}
async function chooseDeclaration(page, declaration) {
  if (!declaration) return null
  const input = page.locator('input[placeholder*="创作声明"]').first()
  if (!(await input.count())) return null
  await input.evaluate(el => el.click())
  await page.waitForTimeout(400)
  const options = page.locator('.bcc-option')
  const all = await options.allInnerTexts()
  const index = all.findIndex(t => t.trim() === declaration)
  if (index < 0) throw new Error(`B站创作声明没有「${declaration}」这个选项；可选：${all.map(t => t.trim()).filter(Boolean).join(' / ')}`)
  await options.nth(index).evaluate(el => el.click())
  await page.waitForTimeout(300)
  const value = await input.inputValue()
  if (value !== declaration) throw new Error(`创作声明没有选上：「${value}」`)
  return value
}

async function uploadAndFill({ dataDir, videoPath, title, description, tags, declaration, visibility, submit }) {
  await ensureVisibleEdge()
  const { chromium } = loadPlaywright()
  const browser = await chromium.connectOverCDP(CDP_URL)
  try {
    const context = browser.contexts()[0]
    const cookies = cookiesFromAuth(dataDir)
    if (cookies.length) await context.addCookies(cookies)
    const page = await context.newPage()
    await page.goto(UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(1500)
    const startText = await bodyText(page)
    if (/登录|扫码/.test(startText) && !/上传视频/.test(startText)) throw new Error('B站网页登录态不可用，请先用 bili_login 重新登录。')
    if (!(await page.locator('input[type=file][accept*=".mp4"]').count())) throw new Error('B站投稿页没有上传控件。')
    await setFileViaCdp(page, videoPath)
    if (!(await waitFor(page, t => t.includes('上传完成'), 300000))) throw new Error('B站网页上传超时（未出现“上传完成”）。')
    const titleInput = page.locator('input[placeholder*="稿件标题"]').first()
    await titleInput.fill(title)
    const editor = page.locator('div.ql-editor:visible').first()
    await editor.fill(description || '')
    await removeTags(page)
    for (const tag of tags) await addTag(page, tag)
    await chooseDeclaration(page, declaration)
    const selectedVisibility = await setVisibility(page, visibility)
    const result = {
      title: await titleInput.inputValue(), description: (await editor.innerText()).trim(),
      tags: await readTags(page), declaration: declaration || null, visibility: selectedVisibility,
      declarations: await page.locator('.bcc-option').allInnerTexts().catch(() => []),
      pageUrl: page.url(),
    }
    return { page, result, browser, context }
  } catch (error) {
    await browser.close().catch(() => {})
    throw error
  }
}
async function clickSubmit(page) {
  const submit = page.getByText('立即投稿', { exact: true }).first()
  if (!(await submit.count())) throw new Error('没找到 B站「立即投稿」按钮。')
  await submit.evaluate(el => el.click())
  await page.waitForTimeout(2000)
  const text = await bodyText(page)
  return { clicked: true, url: page.url(), needsReview: /确认|投稿.*成功|成功|验证/.test(text) ? text.slice(-500) : text.slice(-300) }
}

export function createBilibiliWebTools({ dataDir } = {}) {
  return [
    {
      name: 'fish_bilibili_web_upload',
      description: 'B站网页版发布：在可见 Edge 的创作中心网页上传本地视频并填好标题/简介/标签/创作声明/可见范围，默认 mode=draft 停在「立即投稿」前等用户审核。普通“发视频/发B站/投稿”必须走 draft 停审；只有用户明确说“直接发布/不用停”才用 mode=publish + userConfirmed:true。不会替用户选封面。',
      output: objectOutput,
      parameters: {
        type: 'object', properties: {
          videoPath: { type: 'string', description: '本地视频绝对路径' },
          videoFileName: { type: 'string', description: '表单里的视频文件名；若提供，会与 videoPath 的最后一段核对。' },
          title: { type: 'string' },
          description: { type: 'string' },
          tags: { type: 'string', description: '英文或中文逗号分隔的 B站标签（必填）' },
          declaration: { type: 'string', description: 'B站创作声明，例如 含AI生成内容 / 内容无需标注 / 内容为转载' },
          visibility: { type: 'string', enum: ['public', 'private'] },
          mode: { type: 'string', enum: ['draft', 'publish'] },
          userConfirmed: { type: 'boolean' },
        }, required: ['videoPath', 'title', 'tags'], additionalProperties: false,
      },
      async execute(args = {}) {
        preparedBilibili = null
        if (args.videoFileName && args.videoFileName.trim() !== path.basename(args.videoPath || '')) {
          return { ok: false, error: `视频文件名与视频文件路径不一致：${args.videoFileName} ≠ ${path.basename(args.videoPath || '')}` }
        }
        const tags = String(args.tags || '').split(/[,，]/).map(s => s.trim()).filter(Boolean)
        if (!args.title?.trim()) return { ok: false, error: 'B站网页发布需要标题。' }
        if (!tags.length) return { ok: false, error: 'B站标签必填。' }
        const mode = args.mode || 'draft'
        if (mode === 'publish' && args.userConfirmed !== true) return { ok: false, error: '直接发布需要用户本次明确说“直接发布/不用停下审核”。未操作页面。' }
        try {
          const started = await uploadAndFill({
            dataDir, videoPath: args.videoPath, title: args.title, description: args.description || '',
            tags, declaration: args.declaration || '含AI生成内容', visibility: args.visibility || 'public', submit: false,
          })
          let submitted = false
          if (mode === 'publish') { await clickSubmit(started.page); submitted = true }
          else preparedBilibili = { ...started.result, pageUrl: started.page.url(), videoPath: args.videoPath }
          await started.browser.close().catch(() => {})
          const response = { ok: true, prepared: !submitted, submitted, pageUrl: started.page.url(), result: started.result }
          if (!submitted) response.next = 'B站网页已上传并填好，停在「立即投稿」前。请把信息摘要告诉用户并问：“已完成，是否要我自动发布？” 用户回复“现在发/帮我点发布”才调用 fish_bilibili_web_confirm_publish；回复“待机/我自己看”就不动。'
          else response.published = true
          return response
        } catch (error) {
          return { ok: false, error: `B站网页发布出错：${error?.message || error}` }
        }
      },
    },
    {
      name: 'fish_bilibili_web_confirm_publish',
      description: '用户确认后，对已由 fish_bilibili_web_upload(mode=draft) 填好并停住的 B站网页点击「立即投稿」。没有准备好的页面时必须拒绝。',
      output: objectOutput,
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        if (!preparedBilibili) return { ok: false, error: '没有待确认的 B站网页投稿稿。先用 fish_bilibili_web_upload 以 draft 模式上传并停在编辑页。' }
        try {
          await ensureVisibleEdge()
          const { chromium } = loadPlaywright()
          const browser = await chromium.connectOverCDP(CDP_URL)
          try {
            const context = browser.contexts()[0]
            const page = context.pages().find(x => x.url().includes('member.bilibili.com/platform/upload/video/frame'))
            if (!page) return { ok: false, error: '找不到 B站编辑页，未点投稿。' }
            const title = await page.locator('input[placeholder*="稿件标题"]').first().inputValue().catch(() => '')
            if (title.trim() !== String(preparedBilibili.title).trim()) return { ok: false, error: '当前 B站页面的标题和待审稿不一致，未点投稿。' }
            const submitted = await clickSubmit(page)
            preparedBilibili = null
            return { ok: true, submitted: true, ...submitted }
          } finally { await browser.close().catch(() => {}) }
        } catch (error) {
          return { ok: false, error: `B站网页确认投稿出错：${error?.message || error}` }
        }
      },
    },
  ]
}
