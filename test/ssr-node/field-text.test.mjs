import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Exercise the internal serializer without a browser or a new public API.
const bundled = await build({
  stdin: { contents: "export * from './src/core/text.ts'; export * from './src/core/label.ts'; export * from './src/i18n/index.ts';", resolveDir: process.cwd() },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { rewrite_ical_text, secure_content, secure_url, ingest_config_labels, label_field, label_html, label_text, register_locale, ensure_locale, translate_hook } = await import('data:text/javascript,' + encodeURIComponent(bundled.outputFiles[0].text));

test('FIELD-01: iCalendar TEXT escapes every real newline', () => {
  for (const newline of ['\r\n', '\r', '\n']) {
    assert.equal(rewrite_ical_text('Before' + newline + 'After'), 'Before\\nAfter');
  }
  assert.equal(rewrite_ical_text('Before\\nAfter'), 'Before\\\\nAfter');
  assert.equal(rewrite_ical_text('a;b,c\\d'), 'a\\;b\\,c\\\\d');
});

test('FIELD-02: iCalendar parameters use quoted RFC 6868 encoding', () => {
  assert.equal(rewrite_ical_text('A;ROLE=CHAIR:Other\r\nB"^', true), '"A;ROLE=CHAIR:Other^nB^\'^^"');
});

test('FIELD-03: script tags are rejected in nested field values', () => {
  for (const value of ['<script>dummy</script>', '<ScRiPt src="https://example.com/dummy.js">', '&lt;script&gt;dummy', '&#60;script&#62;dummy', '&#x3c;script&#x3e;dummy', '&amp;lt;script&amp;gt;dummy', '{"label.addtocalendar":"\\u003cscr\\u0069pt>dummy"}']) {
    assert.throws(() => secure_content({ dates: [{ description: value }] }), /script/i);
    assert.throws(() => secure_content(value, false), /script/i);
  }

  assert.deepEqual(secure_content({ name: 'JavaScript workshop', description: '[b]Safe[/b]<br>Text' }), { name: 'JavaScript workshop', description: '[b]Safe[/b]<br>Text' });
});

test('FIELD-04: URI fields cannot carry literal newlines', () => {
  for (const newline of ['\r\n', '\r', '\n']) {
    assert.equal(secure_url('https://example.com/' + newline + 'X-FIELD:Injected', false), false);
  }
  assert.equal(secure_url('https://example.com/?q=%0A', false), true);
});

test('FIELD-05: cleanup preserves literal descriptions and variables without changing other fields', () => {
  const description = '<hjhj> literal\\n &lt;hjhj&gt; &#60;hjhj&#62; &amp;';
  const data = { name: '<b>Title</b>', description, dates: [{ description }], customVar: { text: description } };
  assert.deepEqual(secure_content(data), { ...data, name: 'Title' });
  assert.equal(data.name, '<b>Title</b>');
  assert.equal(Object.hasOwn(secure_content(JSON.parse('{"description":"<hjhj>","__proto__":{"polluted":true}}')), '__proto__'), false);
});

test('FIELD-06: config labels compile to text and tokens before host projection', () => {
  const label = '[b]Save[/b]<BR />Today<br class="spacer">';
  const data = secure_content({ label, customLabels: JSON.stringify({ google: label }), rsvp: { fields: [{ label }] }, name: 'A<BR />B<break>C' });
  ingest_config_labels(data);
  const expected = [{ tag: 'strong', children: ['Save'] }, { tag: 'br' }, 'Today', '<br class="spacer">'];
  assert.deepEqual(label_field(data, 'label'), expected);
  assert.deepEqual(label_field(data.rsvp.fields[0], 'label'), expected);
  assert.deepEqual(translate_hook('google', data), expected);
  assert.equal(label_html(label_field(data, 'label'), 'breaks'), 'Save<br>Today&lt;br class="spacer"&gt;');
  assert.equal(label_html(translate_hook('google', data)), '<strong>Save</strong><br>Today&lt;br class="spacer"&gt;');
  assert.equal(label_text(translate_hook('google', data)), 'Save Today<br class="spacer">');
  assert.equal(data.name, 'A<BR />BC');
});

test('FIELD-08: shipped, registered and fetched locale packs share the token policy', async (t) => {
  const steps = '[ol][li][i]First[/i][/li][li]Second<br class="spacer">[/li][/ol]';
  register_locale('en_GB', { modal: { steps } });
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ modal: { steps } }) }));
  await ensure_locale({ language: 'sv', styleSource: 'https://example.test/assets/' });
  for (const language of ['en_GB', 'sv']) {
    const label = translate_hook('modal.steps', { language });
    assert.equal(typeof label, 'object', `${language} resolves to compiled tokens`);
    assert.equal(label_html(label, 'flow'), '<ol><li><em>First</em></li><li>Second&lt;br class="spacer"&gt;</li></ol>');
    assert.equal(label_html(label), '<em>First</em><br>Second&lt;br class="spacer"&gt;');
    assert.equal(label_text(label), 'First Second<br class="spacer">');
  }
  assert.match(label_html(translate_hook('modal.opensafari.ical.steps', { language: 'en' }), 'flow'), /^<ol><li><strong>/);
});

test('FIELD-07: cleanup is stable and does not create formatting', () => {
  const label = 'A<b<i></i>r>B<BR />C 2 < 3';
  const clean = secure_content(label, false);
  assert.equal(clean, 'AB<BR />C 2 < 3');
  assert.equal(secure_content(clean, false), clean);
});
