import { decodeHTMLStrict } from 'entities/decode';
import { defaultTarget } from './globals';

// Shared literal-text encoding for browser UI, calendar links, and SSR.
// Existing entities are encoded too; this never allows markup.
function escape_html_text(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Attribute encoding always escapes quotes. Keep this unconditional so callers
// and static analysis cannot confuse it with text-node encoding.
function escape_html(value: string): string {
  return escape_html_text(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// The capture lets text renderers split on breaks without parsing any HTML.
const htmlBreak = /(<br\s*\/?>)/gi;

function strip_tags_except_breaks(value: string): string {
  return value
    .split(htmlBreak)
    .map((part, index) => {
      // Only break tokens from the original input can survive cleanup.
      if (index % 2 !== 0 || !part.includes('<')) return part;
      const text: string[] = [];
      const openings: number[] = [];
      for (const char of part) {
        if (char === '<') openings.push(text.length);
        if (char === '>') {
          const opening = openings.pop();
          if (opening !== undefined && opening < text.length - 1) {
            text.length = opening;
            continue;
          }
          // A retained closing bracket separates earlier openings from future text.
          openings.length = 0;
        }
        text.push(char);
      }
      return text.join('');
    })
    .join('');
}

// Render supported pseudo HTML and plain breaks without accepting raw HTML attributes.
// Entities remain text after the browser's single HTML parsing pass.
function safe_html(content: string): string {
  const escaped = content
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/&lt;br\s*\/?&gt;/gi, '<br>');
  return rewrite_html_elements(escaped);
}

// Configuration cleanup is separate from output encoding: it preserves raw values
// for validation/calendar generation and strips unsafe object keys, not HTML attributes.
function assert_no_script(data: unknown): void {
  if (typeof data === 'string') {
    // Detection only: never decode the value that is rendered or serialized.
    const decoded = decodeHTMLStrict(data.replace(/\\u([a-f0-9]{4})/gi, (_match, code: string) => String.fromCharCode(parseInt(code, 16))).replace(/&(?:amp;)*(?:lt|#0*60|#x0*3c);/gi, '<'));
    if (/<\/?script\b/i.test(decoded)) {
      throw new Error('Add to Calendar Button: script tags are not allowed in fields');
    }
  } else if (data && typeof data === 'object') {
    for (const value of Object.values(data)) {
      assert_no_script(value);
    }
  }
}

function secure_content(data: unknown, isJSON = true): unknown {
  assert_no_script(data);
  if (isJSON) {
    const parsed = JSON.parse(JSON.stringify(data)) as unknown;
    strip_unsafe_keys(parsed);
    // Keep source strings for descriptions, variables, and the label-specific ingestion policy.
    const clean = (value: unknown, preserve = false): unknown => {
      if (typeof value === 'string') return preserve ? value : strip_tags_except_breaks(value);
      if (Array.isArray(value)) {
        return value.map((child) => clean(child, preserve));
      }
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, clean(child, preserve || key === 'description' || key === 'customVar' || key === 'label' || key === 'customLabels' || key === 'headline' || key === 'button_label')]));
      }
      return value;
    };
    return clean(parsed);
  } else {
    return strip_tags_except_breaks((data as { toString(): string }).toString());
  }
}

// remove prototype-pollution vectors from parsed json input: keys that would write
// into the prototype chain when copied around have no legitimate use in any config
function strip_unsafe_keys(node: unknown): unknown {
  if (!node || typeof node !== 'object') {
    return node;
  }
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    if (Object.prototype.hasOwnProperty.call(node, key)) {
      delete (node as { [key: string]: unknown })[`${key}`];
    }
  }
  for (const value of Object.values(node)) {
    strip_unsafe_keys(value);
  }
  return node;
}

function parse_object_attribute(value: string): unknown {
  const json = value.trim();
  return strip_unsafe_keys(JSON.parse(json.startsWith('{') ? json : `{${json}}`));
}

// SHARED FUNCTION TO SECURE URLS
function secure_url(url: string, throwError = true): boolean {
  if (/[\r\n]/.test(url)) {
    if (throwError) {
      console.error('Add to Calendar Button: line breaks are not allowed in URLs');
    }
    return false;
  }
  if (url && url.match(/((\.\.\/)|(\.\.\\)|(%2e%2e%2f)|(%252e%252e%252f)|(%2e%2e\/)|(%252e%252e\/)|(\.\.%2f)|(\.\.%252f)|(%2e%2e%5c)|(%252e%252e%255c)|(%2e%2e\\)|(%252e%252e\\)|(\.\.%5c)|(\.\.%255c)|(\.\.%c0%af)|(\.\.%25c0%25af)|(\.\.%c1%9c)|(\.\.%25c1%259c))/gi)) {
    if (throwError) {
      console.error('Seems like the generated URL includes at least one security issue and got blocked. Please check the calendar button parameters!');
    }
    return false;
  }
  // scheme allowlist: relative urls plus everything the button legitimately opens or
  // links (web, calendar subscriptions, android intents, mail, generated ics payloads);
  // control characters and whitespace are ignored for the sniff, like browsers do
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point: browsers ignore them when parsing schemes, so evasion like java\tscript: must be caught
  const scheme = url ? url.replace(/[\u0000-\u0020\u007f-\u009f]/g, '').match(/^([a-z][a-z0-9+.-]*):/i) : null;
  if (scheme) {
    const schemeName = scheme[1]!.toLowerCase();
    const allowed = ['http', 'https', 'webcal', 'webcals', 'mailto', 'intent'].includes(schemeName) || (schemeName === 'data' && /^data:text\/calendar[;,]/i.test(url.trim()));
    if (!allowed) {
      if (throwError) {
        console.error('Seems like the generated URL includes at least one security issue and got blocked. Please check the calendar button parameters!');
      }
      return false;
    }
  }
  return true;
}

// Format conversion, not an HTML sanitizer. Use safe_html for untrusted rich text;
// the clear modes produce plain/calendar text and must not HTML-encode that output.
function rewrite_html_elements(content: string, clear = false, iCalBreaks = false, preserveEntities = false): string {
  // An explicitly empty paragraph represents the user's intent to add a blank line.
  // Normalize it first so every output format handles it like the supported break tag.
  content = content.replace(/\[p\]\s*\[\/p\]/gi, '[br]');
  content = content.replace(/\{p\}\s*\{\/p\}/gi, '{br}');
  if (clear) {
    // Keep real breaks distinct from literal backslash+n until ICS encoding.
    if (iCalBreaks) {
      content = content.replace(/(\[br\s?\/?\]|\{br\s?\/?\}|(\[\/p\](?=.))|(\{\/p\}(?=.)))/gi, '\n');
    } else {
      content = content.replace(/(\[br\s?\/?\]|\{br\s?\/?\}|(\[\/p\](?=.))|(\{\/p\}(?=.)))/gi, ' ');
    }
    // remove any pseudo elements
    content = content.replace(/\[url\](.+?)\[\/url\]/gi, (match: string, p1: string) => {
      return p1.split('|')[0]!;
    });
    content = content.replace(/\{url\}(.+?)\{\/url\}/gi, (match: string, p1: string) => {
      return p1.split('|')[0]!;
    });
    content = content.replace(/\[\/?(hr|[pbui]|strong|em|li|ul|ol|h\d)\]/gi, '');
    content = content.replace(/\{\/?(hr|[pbui]|strong|em|li|ul|ol|h\d)\}/gi, '');
    if (!preserveEntities) {
      // Legacy clear-mode callers retain their existing entity handling.
      content = content.replace(/&(?:nbsp|#160|#xa0);/gi, '\u00a0').replace(/&[#a-z0-9]{1,9};/gi, '');
    }
  } else {
    // and build html for the rest
    // supporting: br, hr, p, strong, u, i, em, li, ul, ol, h (like h1, h2, h3, ...), url (= a)
    content = content.replace(/\[url\]((?:(?!\[\/url\]).)*)\[\/url\]/gi, function (match: string, p1: string) {
      return parse_url_code(p1);
    });
    content = content.replace(/\{url\}((?:(?!\[\/url\]).)*)\{\/url\}/gi, function (match: string, p1: string) {
      return parse_url_code(p1);
    });
    content = content.replace(/\[(\/)?(br|hr|[pbui]|strong|em|li|ul|ol|h\d)(\s?\/?)\]/gi, '<$1$2$3>');
    content = content.replace(/\{(\/)?(br|hr|[pbui]|strong|em|li|ul|ol|h\d)(\s?\/?)\}/gi, '<$1$2$3>');
  }
  return content;
}

// Encode literal description spans once; only complete supported tokens become
// HTML. Generated link attributes and labels are never parsed as more tokens.
function description_html(content: string): string {
  const normalized = content.replace(/\[p\]\s*\[\/p\]/gi, '[br]').replace(/\{p\}\s*\{\/p\}/gi, '{br}');
  const tokens = /(\[url\][\s\S]*?\[\/url\]|\{url\}[\s\S]*?\{\/url\}|\[\/?(?:br|hr|[pbui]|strong|em|li|ul|ol|h\d)\s?\/?\]|\{\/?(?:br|hr|[pbui]|strong|em|li|ul|ol|h\d)\s?\/?\}|\r\n|\r|\n)/gi;
  return normalized
    .split(tokens)
    .map((part, index) => {
      if (index % 2 === 0) return escape_html_text(decodeHTMLStrict(part));
      if (/^[\r\n]/.test(part)) return '<br>';
      const link = part.match(/^(?:\[url\]([\s\S]*)\[\/url\]|\{url\}([\s\S]*)\{\/url\})$/i);
      return link ? parse_url_code(link[1] ?? link[2]!, true) : rewrite_html_elements(part);
    })
    .join('');
}

function parse_url_code(input: string, decodeLabel = false): string {
  const urlText = input.split('|');
  const url = (urlText[0] || '').trim();
  const label = (function () {
    if (urlText.length > 1 && urlText[1] != '') {
      return urlText[1]!;
    } else {
      return url;
    }
  })();
  // Decode labels only, after token parsing. Navigation attributes stay raw.
  const text = decodeLabel ? decodeHTMLStrict(label) : label;
  // descriptions often carry third-party content: only linkify explicit web/calendar/
  // mail schemes (or relative urls) and escape everything - anything else stays text
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point: browsers ignore them when parsing schemes, so evasion like java\tscript: must be caught
  const scheme = url.replace(/[\u0000-\u0020\u007f-\u009f]/g, '').match(/^([a-z][a-z0-9+.-]*):/i);
  if (scheme && !['http', 'https', 'webcal', 'webcals', 'mailto'].includes(scheme[1]!.toLowerCase())) {
    return escape_html_text(text);
  }
  return '<a href="' + escape_html(url) + '" target="' + defaultTarget + '" rel="noopener">' + escape_html_text(text) + '</a>';
}

// SHARED FUNCTIONS TO FORMAT iCAL TEXT
function rewrite_ical_text(content: string, inQuotes = false): string {
  if (inQuotes) {
    // RFC 6868 parameter encoding is distinct from RFC 5545 TEXT escaping.
    content =
      '"' +
      content
        .replace(/\^/g, '^^')
        .replace(/\r\n|\r|\n/g, '^n')
        .replace(/"/g, "^'") +
      '"';
  } else {
    content = content
      .replace(/\\/g, '\\\\')
      .replace(/(,|;)/g, '\\$1')
      .replace(/\r\n|\r|\n/g, '\\n');
  }
  return content;
}

function format_ical_lines(content: string): string {
  const contentArr = content.split('\r\n');
  const result: string[] = [];
  for (const line of contentArr) {
    if (!line || line.length <= 65) {
      result.push(line);
      continue;
    }
    let currentLine = '';
    let position = 0;
    const foldedLines: string[] = [];
    while (position < line.length) {
      const char = line.charAt(position);
      // Check for emoji or surrogate pairs (multibyte characters)
      const isHighSurrogate = char.charCodeAt(0) >= 0xd800 && char.charCodeAt(0) <= 0xdbff;
      const isEscapedChar = position > 0 && line.charAt(position - 1) === '\\';
      // If adding this character would exceed 65 characters and it's safe to break here. We aim for 65 to have space left for special cases
      if ((currentLine + char).length > 65 && !isHighSurrogate && !isEscapedChar) {
        foldedLines.push(currentLine);
        currentLine = '';
      }
      currentLine += char;
      position++;
      // If this was a high surrogate, make sure we include its pair in the same line
      if (isHighSurrogate && position < line.length) {
        currentLine += line.charAt(position);
        position++;
      }
    }
    if (currentLine.length > 0) {
      foldedLines.push(currentLine);
    }
    result.push(foldedLines[0]!);
    for (let i = 1; i < foldedLines.length; i++) {
      result.push(' ' + foldedLines[`${i}`]);
    }
  }

  return result.join('\r\n');
}

export { escape_html, escape_html_text, htmlBreak, strip_tags_except_breaks, safe_html, description_html, assert_no_script, secure_content, secure_url, strip_unsafe_keys, parse_object_attribute, rewrite_html_elements, rewrite_ical_text, format_ical_lines };
