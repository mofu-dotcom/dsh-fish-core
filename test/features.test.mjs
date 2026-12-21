import assert from 'node:assert/strict'
import test from 'node:test'

import { FishCore } from '../lib/core.js'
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
  assert.match(both.forms[0].form, /抖音发布前填写表/)
  assert.match(both.forms[0].form, /标题.*30/)
  assert.match(both.forms[0].form, /定时发布/)
  assert.match(both.forms[1].form, /B站发布前填写表/)
  assert.match(both.forms[1].form, /标签/)
  assert.match(both.forms[1].form, /only_self/)
  assert.match(PUBLISH_GUIDE, /fish_publish_form/)
  assert.equal(getPublishForm('none').ok, false)
})
