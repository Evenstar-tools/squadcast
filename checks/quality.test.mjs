import test from 'node:test'
import assert from 'node:assert/strict'
import { allocate, profiles } from '../public/quality.js'

test('六人房按实际观众分摊上行，低档和仅语音不挤占其他观众预算', () => {
  const viewers = ['auto','hd','low','smooth','voice'].map((watch, id) => ({ id, watch }))
  const plan = allocate(profiles.hd, viewers, 12e6)
  assert.equal(plan.has(4), false)
  assert.equal(plan.get(2).bitrate, 750000)
  assert.equal(plan.get(3).bitrate, 2200000)
  assert.equal(plan.get(0).height, 720)
  assert.equal(plan.get(1).height, 1080)
  assert.equal(plan.get(0).bitrate, plan.get(1).bitrate)
  assert.equal([...plan.values()].reduce((sum, p) => sum + p.bitrate, 0), 12e6)
  const one = allocate(profiles.smooth, viewers.slice(1, 2), 12e6)
  assert.deepEqual(one.get(1), profiles.smooth)
  const limited = allocate(profiles.hd, viewers.map(m => ({ ...m, watch: 'auto' })), 4e6)
  for (const p of limited.values()) {
    assert.equal(p.height, 360)
    assert.equal(p.bitrate, 800000)
  }
})
