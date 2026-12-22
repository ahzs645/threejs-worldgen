import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createStageGate } from './shared/stage-gate.ts'

test('createStageGate hides children added since the last commit only while a frame renders', () => {
  const sky = { visible: true }
  const root = { children: [sky] as { visible: boolean }[] }
  const gate = createStageGate(root)

  const water = { visible: true }
  const hiddenByPage = { visible: false }
  root.children.push(water, hiddenByPage)
  gate.hide()
  assert.equal(sky.visible, true, 'committed children stay visible')
  assert.equal(water.visible, false, 'uncommitted children are hidden for the frame')
  gate.restore()
  assert.equal(water.visible, true, 'restore puts them back')
  assert.equal(hiddenByPage.visible, false, 'restore never shows what was already hidden')

  gate.commit()
  gate.hide()
  assert.equal(water.visible, true, 'committed after its stage compiled')
  gate.restore()
})
