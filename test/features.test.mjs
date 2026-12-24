import assert from 'node:assert/strict'
import test from 'node:test'

import { FishCore } from '../lib/core.js'
import { createDouyinConfirmPublishTool, mergeDouyinDescription } from '../lib/douyin-publish.js'
import { createBilibiliWebTools } from '../lib/bilibili-web-publish.js'
import { featureGate, getFeatureState, isFeatureEnabled, setFeatureState } from '../lib/features.js'
import { getPublishForm, PUBLISH_GUIDE } from '../lib/publish-forms.js'

test('功能选择默认未配置；保存后才开启，可清空，拒绝未知 id', () => {
  const core = new FishCore({ dbPath: ':memory:' })
  try {
    assert.deepEqual(getFeatureState(core), { configured: false, enabled: [] })
    assert.equal(isFeatureEnabled(core, 'bilibili'), false)
    const set = setFeatureState(core, ['bilibili', 'douyin', 'bilibili'])
    assert.equal(set.configured, true)
    assert.deepEqual(set.enabled, ['bilibili', 'douyin'])
    assert.equal(isFeatureEnabled(core, 'bilibili'), true)
    assert.throws(() => setFeatureState(core, ['not-a-feature']), /未知功能/)
    assert.deepEqual(setFeatureState(core, []).enabled, [])
  } finally { core.close() }
})

test('功能门在未开启时拒绝工具本体；开启后原工具正常执行', async () => {
  const core = new FishCore({ dbPath: ':memory:' })
  try {
    let calls = 0
    const [gated] = featureGate(core, 'bilibili', [{ name: 'x', async execute() { calls += 1; return { ok: true } } }])
    assert.equal((await gated.execute({})).code, 'FEATURE_DISABLED')
    assert.equal(calls, 0)
    setFeatureState(core, ['bilibili'])
    assert.deepEqual(await gated.execute({}), { ok: true })
    assert.equal(calls, 1)
  } finally { core.close() }
})

test('发布前表单按渠道区分，并显式说明哪些字段已自动接入', () => {
  const both = getPublishForm('both')
  assert.equal(both.ok, true)
  assert.deepEqual(both.forms.map(x => x.channel), ['douyin', 'bilibili'])
  assert.match(both.forms[0].form, /抖音发布单/)
  assert.match(both.forms[0].form, /标题.*30/)
  assert.match(both.forms[0].form, /定时/)
  assert.match(both.forms[1].form, /B站发布单/)
  assert.match(both.forms[1].form, /标签/)
  assert.match(both.forms[1].form, /仅自己可见/)
  const dForm = both.forms[0].form
  const bForm = both.forms[1].form
  assert.ok(dForm.indexOf('视频文件名') < dForm.indexOf('视频文件路径'))
  assert.ok(dForm.indexOf('视频文件路径') < dForm.indexOf('标题（≤30字'))
  assert.ok(dForm.indexOf('标题（≤30字') < dForm.indexOf('话题（标签'))
  assert.ok(dForm.indexOf('话题（标签') < dForm.indexOf('简介（≤1000字'))
  assert.equal(dForm.includes('添加标签'), false)
  assert.ok(bForm.indexOf('视频文件名') < bForm.indexOf('视频文件路径'))
  assert.ok(bForm.indexOf('视频文件路径') < bForm.indexOf('标题（≤80字'))
  assert.ok(bForm.indexOf('标题（≤80字') < bForm.indexOf('标签（必填'))
  assert.ok(bForm.indexOf('标签（必填') < bForm.indexOf('简介（≤2000字'))
  assert.match(PUBLISH_GUIDE, /fish_publish_form/)
  assert.match(PUBLISH_GUIDE, /发个视频.*不算.*直接发布/)
  assert.equal(getPublishForm('none').ok, false)
})

test('没有待审稿时，两个最终确认工具都会拒绝，不会去点发布', async () => {
  const douyin = await createDouyinConfirmPublishTool().execute({})
  assert.equal(douyin.ok, false)
  assert.match(douyin.error, /没有待确认/)
  const [, biliConfirm] = createBilibiliWebTools({})
  const bili = await biliConfirm.execute({})
  assert.equal(bili.ok, false)
  assert.match(bili.error, /没有待确认/)
})

test('抖音简介与话题合并：三个话题都接在简介后，不再覆盖简介', () => {
  const merged = mergeDouyinDescription('本视频由deepseek-flash-1214生成', '#deepseek #dsh #vibe')
  assert.equal(merged.description, '本视频由deepseek-flash-1214生成 #deepseek #dsh #vibe')
  assert.equal(merged.topics, '')
  assert.equal(mergeDouyinDescription('', 'deepseek,dsh,vibe').description, '#deepseek #dsh #vibe')
  assert.equal(mergeDouyinDescription('已含 #dsh 的简介', 'dsh，vibe').description, '已含 #dsh 的简介 #vibe')
})
