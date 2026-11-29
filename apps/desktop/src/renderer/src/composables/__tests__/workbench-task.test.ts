import assert from 'node:assert/strict'
import { test } from 'node:test'
import { trackWorkbenchTask, type WorkbenchTask } from '../trackWorkbenchTask'
import type { MyaveApi } from '@shared/types'

const flush = () => new Promise<void>(resolve => setImmediate(resolve))

function task(promptId: string): WorkbenchTask {
  return { promptId, submittedAt: '', workflowName: '', history: null, images: [], loadingImages: false,
    notice: null, error: null }
}

test('older preview completing late updates only its own task', async () => {
  type Output = Awaited<ReturnType<MyaveApi['workbenchFetchOutputs']>>
  let finishFirst!: (value: Output) => void
  const first = task('first')
  const second = task('second')
  const image = (id: string): Output => ({
    ok: true, result: { images: [{ name: id, url: id, width: null, height: null }], skipped: 0, notice: null }
  })
  const api: Pick<MyaveApi, 'workbenchHistory' | 'workbenchFetchOutputs'> = {
    workbenchHistory: async ({ promptId }) => ({
      ok: true, result: { status: 'completed', outputs: [promptId], images: [], errorDetail: null }
    }),
    workbenchFetchOutputs: async ({ promptId }) => promptId === 'first'
      ? new Promise<Output>(resolve => { finishFirst = resolve })
      : image(promptId)
  }
  trackWorkbenchTask(first, api)
  await flush()
  trackWorkbenchTask(second, api)
  await flush()
  finishFirst(image('first'))
  await flush()
  assert.deepEqual(first.history?.outputs, ['first'])
  assert.deepEqual(second.history?.outputs, ['second'])
  assert.equal(first.images[0]?.name, 'first')
  assert.equal(second.images[0]?.name, 'second')
})
