import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { apply } from '../index.js'

function makeHost() {
  const registry = new Map()
  const cleanups = []
  const ctx = {
    tools: {
      register(tool) {
        if (registry.has(tool.name)) throw new Error(`duplicate ${tool.name}`)
        registry.set(tool.name, tool)
        return () => registry.delete(tool.name)
      },
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
      return dispose
    },
    logger: { info() {}, warn() {} },
  }
  return { ctx, registry, cleanups }
}

test('DSH 入口注册 23 个工具；创建 → 记忆 → 切换 MBTI → 上下文 → 导出可用', async () => {
  const { ctx, registry, cleanups } = makeHost()
  apply(ctx, { dbPath: ':memory:' })
  assert.deepEqual([...registry.keys()].sort(), [
    'bili_asr',
    'bili_browse',
    'bili_comment',
    'bili_inbox',
    'bili_login',
    'bili_publish',
    'bili_video',
    'fish_bilibili_web_confirm_publish',
    'fish_bilibili_web_upload',
    'fish_context',
    'fish_create',
    'fish_douyin_confirm_publish',
    'fish_douyin_upload',
    'fish_douyin_verify_sms',
    'fish_export',
    'fish_features',
    'fish_forget',
    'fish_list',
    'fish_publish_form',
    'fish_recall',
    'fish_remember',
    'fish_set_mbti',
    'fish_use',
  ])

  const created = await registry.get('fish_create').execute({
    name: '小满',
    owner_name: '阿泽',
    owner_address: '老板',
    mbti: 'INFP',
    strength: 'standard',
  }, {})
  assert.equal(created.ok, true)
  const characterId = created.character.id
  assert.equal(created.character.name, '小满')

  const list = await registry.get('fish_list').execute({}, {})
  assert.equal(list.active_character_id, characterId)
  assert.equal(list.characters.length, 1)

  const privateMemory = await registry.get('fish_remember').execute({
    content: '主人喝冰美式不加糖。',
    scope: 'owner_private',
  }, {})
  assert.equal(privateMemory.memory.scope, 'owner_private')
  await registry.get('fish_remember').execute({
    content: '在 B 站看到一个做陶艺的公开视频。',
    scope: 'public',
    kind: 'experience',
  }, {})

  const publicContext = await registry.get('fish_context').execute({
    channel: 'bilibili',
    audience_type: 'public',
  }, {})
  assert.match(publicContext.text, /陶艺/)
  assert.doesNotMatch(publicContext.text, /冰美式|阿泽|老板/)

  const ownerContext = await registry.get('fish_context').execute({
    channel: 'dsh',
    audience_type: 'owner',
  }, {})
  assert.match(ownerContext.text, /冰美式/)
  assert.match(ownerContext.text, /阿泽/)
  assert.match(ownerContext.text, /INFP · 调停者/)

  const switched = await registry.get('fish_set_mbti').execute({
    mbti: 'ENTP',
    strength: 'strong',
  }, {})
  assert.equal(switched.ok, true)
  assert.equal(switched.character.mbti, 'ENTP')
  assert.equal(switched.memoryCount, 2)
  const styled = await registry.get('fish_context').execute({ channel: 'dsh', audience_type: 'owner' }, {})
  assert.match(styled.text, /ENTP · 辩论家/)
  assert.match(styled.text, /冰美式/)
  const preview = await registry.get('fish_context').execute({
    channel: 'dsh', audience_type: 'owner', preview_mbti: 'ISFJ',
  }, {})
  assert.equal(preview.mbti, 'ISFJ')
  assert.match(preview.text, /ISFJ · 守卫者/)
  assert.match(preview.text, /冰美式/)
  assert.equal((await registry.get('fish_list').execute({}, {})).characters[0].mbti, 'ENTP')

  const recalled = await registry.get('fish_recall').execute({
    query: '咖啡',
    audience_type: 'public',
  }, {})
  assert.equal(recalled.memories.length, 0)

  const ownerRecalled = await registry.get('fish_recall').execute({
    query: '冰美式',
    audience_type: 'owner',
  }, {})
  assert.equal(ownerRecalled.memories.length, 1)

  const exported = await registry.get('fish_export').execute({}, {})
  assert.equal(exported.format, 'fish-core.bundle/1')
  assert.equal(exported.character.id, characterId)
  assert.equal(exported.memories.length, 2)

  const forgotten = await registry.get('fish_forget').execute({
    memory_id: privateMemory.memory.id,
  }, {})
  assert.equal(forgotten.forgotten, true)
  assert.equal((await registry.get('fish_export').execute({}, {})).memories.length, 1)

  for (const cleanup of cleanups.reverse()) cleanup()
  assert.equal(registry.size, 0)
})

test('插件清单、文案与版本声明保持自洽', async () => {
  const root = new URL('../', import.meta.url)
  const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))
  assert.equal(pkg.name, 'dsh-fish-core')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.match(pkg.engines.dsh, /0\.3\.0-rc\.3/)
  assert.ok(pkg.exports['./core'])
  assert.ok(pkg.files.includes('lib'))
  assert.equal(pkg.files.includes('docs'), false)
  assert.equal(pkg.files.includes('scripts'), false)

  const patch = await readFile(new URL('cordis.patch.yml', root), 'utf8')
  assert.match(patch, /id: fish-core/)
  assert.match(patch, /name: dsh-fish-core/)

  const zh = JSON.parse(await readFile(new URL('locale/zh.json', root), 'utf8'))
  const en = JSON.parse(await readFile(new URL('locale/en.json', root), 'utf8'))
  assert.ok(zh.meta.title && zh.meta.description)
  assert.ok(en.meta.title && en.meta.description)
  const icon = await readFile(new URL('icon.svg', root), 'utf8')
  assert.match(icon, /^<svg[^>]+viewBox="0 0 36 36"/)
})
