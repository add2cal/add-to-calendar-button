import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atcb_action } from '../../dist/commonjs/index.js';
import { PRO_EVT_KEY, proEvtConfig } from '../fixtures/pro.js';

const output = { options: ['google'], sink: true, styleSource: 'https://example.test/assets' };

test('ACTION-01: DOM-free calendar link generation needs no locale request', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('{}'));
  const link = await atcb_action({ ...output, name: 'Planning', startDate: '2050-06-15', language: 'fr' });
  assert.equal(new URL(link).searchParams.get('text'), 'Planning');
  assert.equal(fetch.mock.callCount(), 0);
});

test('ACTION-02: DOM-free PRO generation still loads the event configuration', async (t) => {
  const configUrl = `https://event.caldn.net/${PRO_EVT_KEY}/config.json`;
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => new Response(String(url) === configUrl ? JSON.stringify(proEvtConfig({ options: ['google'] })) : '{}'));
  const link = await atcb_action({ ...output, prokey: PRO_EVT_KEY, language: 'de' });
  assert.equal(new URL(link).searchParams.get('text'), 'PRO Demo Event');
  assert.deepEqual(
    fetch.mock.calls.map(({ arguments: [url] }) => String(url)),
    [configUrl],
  );
});
