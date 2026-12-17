import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

test('independent paddles follow wrists and torso across render-only frames', async (t) => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { DuoPoseTracker } = await vite.ssrLoadModule('/src/duoTracker.ts');
  const crops = [];
  const ctx = { canvas: { width: 320, height: 360 }, drawImage(_, x) { crops.push(x); } };
  globalThis.document = { createElement: () => ({ getContext: () => ctx }) };
  globalThis.window = { addEventListener() {} };
  const tracker = new DuoPoseTracker();
  tracker.videoEl = { readyState: 4, videoWidth: 640, videoHeight: 360, currentTime: 0 };
  tracker.getState().cameraActive = true;
  tracker.vfcHandle = 1;

  const players = [0, 1].map(() => ({ shoulder: 0.4, wrist: 0.4, seen: true }));
  tracker.models = players.map((input) => ({
    detectForVideo() {
      if (!input.seen) return { landmarks: [] };
      const pose = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.3, visibility: 1 }));
      pose[11].x = 0.6;
      pose[12].x = 0.4;
      pose[11].y = pose[12].y = input.shoulder;
      pose[15].y = pose[16].y = input.wrist;
      return { landmarks: [pose] };
    },
  }));
  let now = 100;
  const step = (fresh = true) => {
    tracker.hasNewVideoFrame = fresh;
    now += 16;
    return tracker.update(0.016, now, 2).players.map((p) => p.paddleY);
  };
  step();
  assert.deepEqual(crops, [320, 0]);
  players[0].wrist -= 0.12;
  players[1].wrist += 0.12;
  const first = step();
  const between = step(false);
  assert.equal(crops.length, 4);
  assert.ok(between[0] < first[0] && between[1] > first[1]);
  assert.ok(Math.abs(first[0] - 0.5) <= 0.016 * 3.8 + Number.EPSILON);

  tracker.setDuelControl('squat');
  step();
  players[0].shoulder += 0.1;
  players[1].shoulder -= 0.1;
  for (let i = 0; i < 12; i++) step();
  const [low, high] = step();
  assert.ok(low > 0.7 && high < 0.3);
  players[0].seen = false;
  for (let i = 0; i < 16; i++) step();
  assert.deepEqual(tracker.getState().players.map((p) => p.detected), [false, true]);
});
