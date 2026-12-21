import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { FishCore, buildPersonaText } from '../lib/core.js'
import { getExternalContext, writeBridgeConfig } from '../lib/external-memory.js'
import { MBTI_CODES } from '../lib/mbti.js'

function freshCore() {
  let clock = Date.parse('2026-12-18T12:00:00.000Z')
  return new FishCore({ dbPath: ':memory:', now: () => (clock += 1000) })
}

function seedCharacter(core) {
  return core.createCharacter({
    name: '小满',
    ownerName: '阿泽',
    ownerAddress: '老板',
    mbti: 'INFP',
    strength: 'standard',
  })
}

test('createCharacter 生成可用且可重复读取的人格卡', () => {
  const core = freshCore()
  const character = seedCharacter(core)

  assert.match(character.id, /^fish_[a-f0-9]{12}$/)
  assert.equal(character.name, '小满')
  assert.equal(character.owner.name, '阿泽')
  assert.equal(character.owner.address, '老板')
  assert.equal(character.mbti, 'INFP')
  assert.equal(character.strength, 'standard')
  assert.equal(core.getActiveCharacterId(), character.id)
  assert.match(buildPersonaText(character), /INFP · 调停者/)
  assert.match(buildPersonaText(character), /偏 I/)
  assert.equal(core.listCharacters().length, 1)
  core.close()
})

test('分层记忆：公开 / 联系人 / 主人私密不会串台', () => {
  const core = freshCore()
  const character = seedCharacter(core)

  core.remember(character.id, { content: '主人喝冰美式不加糖，还总熬夜。', scope: 'owner_private' })
  core.remember(character.id, { content: '在 B 站看到一个木工视频，觉得很有意思。', scope: 'public', kind: 'experience' })
  core.remember(character.id, { content: '小琳在准备考研，喜欢猫。', scope: 'contact_private', contactId: 'fan_a' })
  core.remember(character.id, { content: '阿凯最近在找新工作。', scope: 'contact_private', contactId: 'fan_b' })

  const publicContext = core.buildContext(character.id, { channel: 'bilibili', audience: { type: 'public' } })
  assert.match(publicContext.text, /木工视频/)
  assert.doesNotMatch(publicContext.text, /冰美式|阿泽|小琳|阿凯/)
  assert.doesNotMatch(publicContext.text, /老板/)

  const contactA = core.buildContext(character.id, {
    channel: 'qq',
    audience: { type: 'contact', contactId: 'fan_a' },
  })
  assert.match(contactA.text, /小琳/)
  assert.doesNotMatch(contactA.text, /阿凯|冰美式|阿泽/)

  const ownerContext = core.buildContext(character.id, {
    channel: 'dsh',
    audience: { type: 'owner' },
  })
  assert.match(ownerContext.text, /冰美式/)
  assert.match(ownerContext.text, /阿泽/)
  assert.equal(ownerContext.memoryIds.length, 4)
  core.close()
})

test('recall 也遵守受众范围，并可按话题召回', () => {
  const core = freshCore()
  const character = seedCharacter(core)
  core.remember(character.id, { content: '主人喜欢喝手冲咖啡。', scope: 'owner_private' })
  core.remember(character.id, { content: '一条关于咖啡产地的公开视频。', scope: 'public' })

  const ownerHits = core.recall(character.id, { query: '咖啡', audience: { type: 'owner' } })
  assert.equal(ownerHits.length, 2)
  assert.ok(ownerHits.every((memory) => memory.recallCount === 1))

  const publicHits = core.recall(character.id, { query: '咖啡', audience: { type: 'public' } })
  assert.equal(publicHits.length, 1)
  assert.equal(publicHits[0].scope, 'public')

  const strangerHits = core.recall(character.id, { query: '手冲', audience: { type: 'public' } })
  assert.equal(strangerHits.length, 0)

  assert.throws(() => core.recall(character.id, { query: '咖啡' }), /audience/)
  assert.throws(
    () => core.recall(character.id, { query: '咖啡', audience: { type: 'contact' } }),
    /contactId/,
  )
  core.close()
})

test('remember / observe 的输入约束', () => {
  const core = freshCore()
  const character = seedCharacter(core)

  assert.throws(
    () => core.remember(character.id, { content: '只给某个粉丝', scope: 'contact_private' }),
    /contactId/,
  )
  assert.throws(() => core.remember(character.id, { content: '' }), /content/)
  assert.throws(() => core.remember(character.id, { content: 'x', scope: 'everywhere' }), /scope/)

  const publicEvent = core.observe(character.id, {
    channel: 'bilibili',
    actorType: 'public',
    actorId: 'passerby',
    content: { text: '在吗' },
  })
  assert.equal(publicEvent.scope, 'public')
  assert.equal(publicEvent.actorType, 'public')

  const contactEvent = core.observe(character.id, {
    channel: 'douyin',
    actorType: 'contact',
    actorId: 'fan_x',
    content: '你好',
  })
  assert.equal(contactEvent.scope, 'contact_private')
  assert.equal(contactEvent.scopeKey, 'fan_x')
  assert.throws(
    () => core.observe(character.id, { channel: 'douyin', actorType: 'contact', content: '你好' }),
    /actorId/,
  )
  core.close()
})

test('对外动作默认需要审批，且可以逐项改策略', () => {
  const core = freshCore()
  const character = seedCharacter(core)

  assert.deepEqual(core.checkOutbound(character.id, 'owner_private_reply'), {
    characterId: character.id,
    action: 'owner_private_reply',
    mode: 'allow',
    allowed: true,
    needsApproval: false,
  })
  assert.equal(core.checkOutbound(character.id, 'public_comment').needsApproval, true)
  assert.equal(core.checkOutbound(character.id, 'public_post').allowed, false)
  assert.equal(core.checkOutbound(character.id, 'direct_message').needsApproval, true)
  assert.throws(() => core.checkOutbound(character.id, 'rm -rf /'), /未知/)

  core.setPolicy(character.id, 'public_comment', 'deny')
  assert.equal(core.checkOutbound(character.id, 'public_comment').mode, 'deny')
  core.setPolicy(character.id, 'public_comment', 'allow')
  assert.equal(core.checkOutbound(character.id, 'public_comment').allowed, true)
  core.close()
})

test('forget 之后记忆不再出现，导出 / 导入能带走同一只鱼', () => {
  const core = freshCore()
  const character = seedCharacter(core)
  const privateMemory = core.remember(character.id, { content: '主人的生日是 7 月 9 日。', scope: 'owner_private' })
  core.remember(character.id, { content: '喜欢看猫猫视频。', scope: 'public' })
  core.observe(character.id, { channel: 'dsh', actorType: 'owner', content: '晚安' })

  const bundle = core.exportBundle(character.id)
  assert.equal(bundle.format, 'fish-core.bundle/1')
  assert.equal(bundle.character.id, character.id)
  assert.equal(bundle.memories.length, 2)
  assert.equal(bundle.events.length, 1)
  assert.match(bundle.warning, /私密/)
  assert.doesNotThrow(() => JSON.stringify(bundle))

  const restored = freshCore()
  const imported = restored.importBundle(JSON.parse(JSON.stringify(bundle)))
  assert.equal(imported.id, character.id)
  assert.equal(restored.getCharacter(character.id).name, '小满')
  assert.match(
    restored.buildContext(character.id, { channel: 'dsh', audience: { type: 'owner' } }).text,
    /7 月 9 日/,
  )
  assert.throws(() => restored.importBundle(bundle), /已存在/)

  assert.equal(core.forgetMemory(character.id, privateMemory.id), true)
  assert.equal(core.forgetMemory(character.id, privateMemory.id), false)
  assert.doesNotMatch(
    core.buildContext(character.id, { channel: 'dsh', audience: { type: 'owner' } }).text,
    /7 月 9 日/,
  )
  restored.close()
  core.close()
})

test('多只鱼互不串记忆，useCharacter 只切当前角色', () => {
  const core = freshCore()
  const first = seedCharacter(core)
  const second = core.createCharacter({ name: '团子', mbti: 'ENFP' })
  assert.equal(core.getActiveCharacterId(), first.id)

  core.remember(first.id, { content: '小满专属记忆：喜欢下雨。' })
  core.remember(second.id, { content: '团子专属记忆：喜欢晒太阳。' })
  const firstContext = core.buildContext(first.id, { channel: 'dsh', audience: { type: 'owner' } }).text
  const secondContext = core.buildContext(second.id, { channel: 'dsh', audience: { type: 'owner' } }).text
  assert.match(firstContext, /小满专属记忆/)
  assert.doesNotMatch(firstContext, /团子专属记忆/)
  assert.match(secondContext, /团子专属记忆/)
  assert.doesNotMatch(secondContext, /小满专属记忆/)

  core.useCharacter(second.id)
  assert.equal(core.getActiveCharacterId(), second.id)
  assert.equal(core.recall(undefined, { query: '晒太阳', audience: { type: 'owner' } }).length, 1)
  core.close()
})

test('dataDir 会真正落盘到 fish-core.sqlite，并在重开后保留', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fish-core-data-dir-'))
  try {
    const first = new FishCore({ dataDir: dir })
    const character = first.createCharacter({ name: '小满', mbti: 'ISFJ' })
    first.remember(character.id, { content: '这只鱼住在自己的鱼缸目录里。' })
    first.close()

    assert.equal(existsSync(join(dir, 'fish-core.sqlite')), true)
    const second = new FishCore({ dataDir: dir })
    assert.equal(second.getCharacter(character.id)?.name, '小满')
    assert.match(
      second.buildContext(character.id, { channel: 'dsh', audience: { type: 'owner' } }).text,
      /自己的鱼缸目录/,
    )
    second.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('MBTI 与记忆分离：换风格或预览不改变同一批记忆', () => {
  const core = freshCore()
  const character = seedCharacter(core)
  core.remember(character.id, { content: '主人喝冰美式不加糖，还总熬夜。', scope: 'owner_private' })
  const before = core.buildContext(character.id, { channel: 'dsh', audience: { type: 'owner' } })
  assert.match(before.text, /INFP · 调停者/)
  assert.match(before.text, /冰美式/)

  const switched = core.setMbti(character.id, 'entj', 'strong')
  assert.equal(switched.id, character.id)
  assert.equal(switched.mbti, 'ENTJ')
  assert.equal(switched.strength, 'strong')
  assert.equal(core.memoryCount(character.id), 1)

  const after = core.buildContext(character.id, { channel: 'dsh', audience: { type: 'owner' } })
  assert.match(after.text, /ENTJ · 指挥官/)
  assert.match(after.text, /冰美式/)
  assert.doesNotMatch(after.text, /INFP · 调停者/)
  assert.equal(core.recall(character.id, { query: '冰美式', audience: { type: 'owner' }, record: false })[0].content,
    '主人喝冰美式不加糖，还总熬夜。')

  const preview = core.buildContext(character.id, {
    channel: 'dsh', audience: { type: 'owner' }, mbti: 'ISFP', strength: 'light',
  })
  assert.equal(preview.mbti, 'ISFP')
  assert.match(preview.text, /ISFP · 探险家/)
  assert.match(preview.text, /冰美式/)
  assert.equal(core.getCharacter(character.id).mbti, 'ENTJ')
  assert.equal(core.memoryCount(character.id), 1)
  core.close()
})

test('16 种 MBTI 都可作为同一记忆库的风格，非法值被拒绝', () => {
  const core = freshCore()
  const character = seedCharacter(core)
  core.remember(character.id, { content: '一个共同的记忆锚点。' })
  assert.equal(MBTI_CODES.length, 16)
  for (const code of MBTI_CODES) {
    const context = core.buildContext(character.id, {
      channel: 'dsh', audience: { type: 'owner' }, mbti: code,
    })
    assert.match(context.text, new RegExp(`${code} · `))
    assert.match(context.text, /一个共同的记忆锚点/)
  }
  assert.throws(() => core.createCharacter({ name: '无性格' }), /mbti/)
  assert.throws(() => core.setMbti(character.id, 'XXXX'), /mbti/)
  assert.throws(() => core.setMbti(character.id, 'INFP', 'extreme'), /strength/)
  core.close()
})

test('表达风格是每轮渲染的可检查规则，强度与长度分开', () => {
  const core = freshCore()
  const character = seedCharacter(core)
  core.remember(character.id, { content: '可检查风格测试的锚点。' })
  for (const strength of ['light', 'standard', 'strong']) {
    const context = core.buildContext(character.id, {
      channel: 'dsh', audience: { type: 'owner' }, mbti: 'ENFP', strength,
    })
    for (const rule of ['先反应，再说理', '态度要落地', '长度另设上限，不和风格绑在一起', '普通聊天默认 1–4 句', '发出前自检']) {
      assert.match(context.text, new RegExp(rule))
    }
    assert.match(context.text, /表达执行规则/)
    assert.match(context.text, /可检查风格测试的锚点/)
  }
  const strong = core.buildContext(character.id, { channel: 'dsh', audience: { type: 'owner' }, strength: 'strong' })
  const light = core.buildContext(character.id, { channel: 'dsh', audience: { type: 'owner' }, strength: 'light' })
  assert.match(strong.text, /至少一处能指认的个人表达/)
  assert.doesNotMatch(strong.text, /倾向只在用词和轻微反应里露出/)
  assert.match(light.text, /倾向只在用词和轻微反应里露出/)
  assert.doesNotMatch(light.text, /至少一处能指认的个人表达/)
  core.close()
})

test('v1 数据库升级后保留角色，并补上 mbti / strength 列', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fish-core-v1-'))
  const dbPath = join(dir, 'fish-core.sqlite')
  try {
    const oldDb = new DatabaseSync(dbPath)
    oldDb.exec(`
      CREATE TABLE characters (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_id TEXT NOT NULL DEFAULT 'owner',
        owner_name TEXT NOT NULL DEFAULT '', owner_address TEXT NOT NULL DEFAULT '你',
        seed TEXT NOT NULL DEFAULT 'blank', summary TEXT NOT NULL DEFAULT '',
        traits_json TEXT NOT NULL DEFAULT '[]', tone TEXT NOT NULL DEFAULT '',
        boundaries_json TEXT NOT NULL DEFAULT '[]', policy_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )
    `)
    oldDb.prepare("INSERT INTO characters(id,name,created_at,updated_at) VALUES ('fish_legacy','旧鱼','2026-01-01','2026-01-01')").run()
    oldDb.exec('PRAGMA user_version = 1')
    oldDb.close()

    const upgraded = new FishCore({ dbPath })
    assert.equal(upgraded.listCharacters().length, 1)
    assert.equal(upgraded.listCharacters()[0].mbti, 'INFP')
    assert.equal(upgraded.listCharacters()[0].strength, 'standard')
    assert.ok(upgraded.getCharacter('fish_legacy'))
    upgraded.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('对外记忆桥只读、按场景和受众裁剪；公开/联系人/主人私密不串台', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fish-external-'))
  try {
    const dbPath = join(dir, 'fish-core.sqlite')
    const core = new FishCore({ dbPath })
    const character = seedCharacter(core)
    const ownerMemory = core.remember(character.id, { content: '对外桥测试的秘密：主人喝冰美式。', scope: 'owner_private' })
    core.remember(character.id, { content: '对外桥测试的公开记忆：她喜欢猫和手作。', scope: 'public' })
    core.remember(character.id, { content: '对外桥测试的小琳记忆：小琳在准备考研。', scope: 'contact_private', contactId: 'fan_a' })
    core.remember(character.id, { content: '对外桥测试的阿凯记忆：阿凯在找工作。', scope: 'contact_private', contactId: 'fan_b' })
    const recallBefore = core.db.prepare('SELECT recall_count FROM memories WHERE id = ?').get(ownerMemory.id).recall_count
    core.close()

    const publicContext = getExternalContext({ dbPath, scene: 'comment', audience: { type: 'public' }, query: '猫' })
    assert.equal(publicContext.ok, true)
    assert.equal(publicContext.characterId, character.id)
    assert.equal(publicContext.name, '小满')
    assert.match(publicContext.text, /公开记忆/)
    assert.doesNotMatch(publicContext.text, /冰美式|小琳|阿凯/)
    assert.equal(publicContext.memoryIds.length, 1)
    assert.match(publicContext.text, /对外使用规则/)
    const publicFallback = getExternalContext({ dbPath, scene: 'description', audience: { type: 'public' }, query: '完全无关的检索词' })
    assert.match(publicFallback.text, /公开记忆/)
    assert.doesNotMatch(publicFallback.text, /冰美式|小琳|阿凯/)

    const contactContext = getExternalContext({
      dbPath, scene: 'dm_reply', audience: { type: 'contact', contactId: 'fan_a' }, query: '考研',
    })
    assert.match(contactContext.text, /小琳/)
    assert.doesNotMatch(contactContext.text, /阿凯|冰美式|公开记忆/)
    assert.equal(contactContext.memoryIds.length, 1)

    assert.throws(() => getExternalContext({ dbPath, scene: 'dm_reply', audience: { type: 'owner' } }), /audience/)
    const readonly = new FishCore({ dbPath, readOnly: true })
    assert.throws(() => readonly.remember(character.id, { content: '不应写入' }), /readonly|read-only/i)
    assert.equal(readonly.db.prepare('SELECT recall_count FROM memories WHERE id = ?').get(ownerMemory.id).recall_count, recallBefore)
    readonly.close()

    const configPath = join(dir, 'bridge.json')
    const config = writeBridgeConfig(configPath, { dbPath, modulePath: join(process.cwd(), 'lib', 'external-memory.js') })
    assert.equal(config.enabled, true)
    assert.equal(config.version, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
