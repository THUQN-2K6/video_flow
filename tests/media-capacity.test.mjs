import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bytesForMegabytes, DiskCapacityError, findSilentNarration, orderedOverlap, requireDiskSpace,
  scratchBytes, stageTimeout, timelineOffset } from '../src/media/media-capacity.mjs';
import { accountMediaBudget, durationModes, workspaceBudget } from '../src/media/media-policy.mjs';
import { uncoveredSpeech } from '../client_user/speech-coverage.mjs';

test('long videos extend stage time while retaining a finite deadline', () => {
  assert.equal(stageTimeout(0, 60, 8), 3_600_000);
  assert.equal(stageTimeout(7200, 60, 8), 57_600_000);
  assert.ok(stageTimeout(10_000_000, 60, 8) < 2 ** 31);
  assert.equal(scratchBytes(7200, 0), 1_152_000_000);
  assert.equal(scratchBytes(7200, 0, { source: false, mix: false }), 691_200_000);
});

test('workspace rejects a disk reservation larger than available space', async () => {
  await assert.rejects(requireDiskSpace(process.cwd(), Number.MAX_SAFE_INTEGER), DiskCapacityError);
});

test('an admin can reserve a workspace for either long mode at the full source size', () => {
  const adminBudget = accountMediaBudget('admin', bytesForMegabytes(24 * 1024));
  for (const mode of [durationModes['two-hours'], durationModes.unlimited]) {
    assert.ok(workspaceBudget(mode, bytesForMegabytes(4096)) <= adminBudget);
  }
});

test('timed review finds the same source IDs for adjacent and overlapping cues', () => {
  const cues = [
    { id: 1, start: 0, end: 1.5 }, { id: 2, start: .9, end: 4 },
    { id: 3, start: 1.5, end: 2.1 }, { id: 4, start: 2.9, end: 3.5 },
  ];
  const match = orderedOverlap(cues);
  for (const [start, end] of [[0, 1], [1, 1.5], [1.5, 1.9], [1.899, 3], [3, 4], [4, 5]]) {
    assert.deepEqual(match(start, end), cues.filter((cue) => cue.start < end && cue.end > start));
  }
});

test('video time offsets accumulate simultaneous holds in timestamp order', () => {
  const expression = timelineOffset([
    { sourceAt: 5, seconds: .25 }, { sourceAt: 2, seconds: 1 }, { sourceAt: 5, seconds: .5 },
  ]);
  assert.equal(expression, 'if(lt(T,5.000000),if(lt(T,2.000000),0.000000,1.000000),1.750000)');
});

test('review finds only the remaining parts when edits cover some or all of a speech gap', () => {
  const gaps = [{ start: 2, end: 5 }, { start: 7, end: 8 }];
  const rows = [{ start: 1, end: 3 }, { start: 4, end: 5 }, { start: 7, end: 7.5 }, { start: 7.5, end: 8 }];
  assert.deepEqual(uncoveredSpeech(gaps, rows), [{ start: 3, end: 4 }]);
});

test('MP4 audit distinguishes a silent narration row from quiet between two rows', () => {
  const rows = [{ id: 1, speechStart: .5, speechEnd: 1 }, { id: 2, speechStart: 3, speechEnd: 4 }];
  assert.equal(findSilentNarration(rows, [{ start: 1, end: 3 }]), undefined);
  assert.equal(findSilentNarration(rows, [{ start: 1, end: 3 }, { start: 3.01, end: 4.08 }]), rows[1]);
});
