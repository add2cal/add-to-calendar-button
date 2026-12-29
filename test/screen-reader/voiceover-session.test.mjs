import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withVoiceOverSession } from './voiceover-session.ts';

function launchTimeout() {
  const cause = Object.assign(new Error('spawnSync /usr/bin/osascript ETIMEDOUT'), { code: 'ETIMEDOUT', path: '/usr/bin/osascript' });
  return new Error('VoiceOver cannot be started', { cause: new Error('VoiceOver cannot be started', { cause }) });
}

for (const recover of [true, false]) {
  test(`VoiceOver startup timeout ${recover ? 'recovers after a delay' : 'fails after one retry'}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(console, 'warn', () => {});
    const calls = [];
    const error = launchTimeout();
    const reader = {
      async start(options) {
        assert.equal(options.capture, 'initial');
        calls.push('start');
        if (!recover || calls.length === 1) throw error;
      },
      async stop() {
        calls.push('stop');
      },
    };
    const session = withVoiceOverSession(reader, async () => calls.push('use'));
    await Promise.resolve();
    t.mock.timers.tick(4999);
    assert.deepEqual(calls, ['start']);
    t.mock.timers.tick(1);
    if (recover) {
      await session;
      assert.deepEqual(calls, ['start', 'start', 'use', 'stop']);
    } else {
      await assert.rejects(session, error);
      assert.deepEqual(calls, ['start', 'start']);
    }
  });
}

test('VoiceOver setup errors other than osascript timeouts fail immediately', async () => {
  const error = new Error('Permission denied');
  const start = () => Promise.reject(error);
  await assert.rejects(withVoiceOverSession({ start, stop: assert.fail }, assert.fail), error);
});

test('VoiceOver stops after a scenario failure without retrying the scenario', async () => {
  const calls = [];
  const reader = { start: async () => calls.push('start'), stop: async () => calls.push('stop') };
  const error = launchTimeout();
  await assert.rejects(
    withVoiceOverSession(reader, async () => {
      calls.push('use');
      throw error;
    }),
    error,
  );
  assert.deepEqual(calls, ['start', 'use', 'stop']);
});
