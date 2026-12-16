import { escape_html_text, strip_unsafe_keys } from './text';

type Container = 'strong' | 'em' | 'ol' | 'ul' | 'li';
type ElementPart = { tag: Container; children: LabelPart[] };
type LabelPart = string | { tag: 'br' } | ElementPart;
type Frame = ElementPart & { start: number; delimiter: string };
type Label = string | LabelPart[];
type LabelMode = 'phrasing' | 'flow' | 'breaks';

// Read complete candidates, including unsupported ones, without interpreting HTML
// or decoding entities. Only the exact forms below can produce elements.
const candidates = /<\/?[a-z]|\[[^\][\r\n]*\]|\{[^{}\r\n]*\}/gi;
const literalBreak = /^<br\s*\/?>$/i;
const pseudoBreak = /^(?:\[br\s?\/?\]|\{br\s?\/?\})$/i;
const rawPair = /^<(\/?)(strong|ol|li)>$/i;
const pseudoPair = /^(?:\[|\{)(\/?)(b|i|strong|em|ol|ul|li)(?:\]|\})$/i;

function container(name: string): Container | undefined {
  switch (name) {
    case 'b':
    case 'strong':
      return 'strong';
    case 'i':
    case 'em':
      return 'em';
    case 'ol':
    case 'ul':
    case 'li':
      return name;
    default:
      return undefined;
  }
}

function isList(tag?: Container): boolean {
  return tag === 'ol' || tag === 'ul';
}

// Angle tokens are opaque, including quoted attribute text. Stop at the next
// unquoted opener or the end of the string if the current token is incomplete.
function angleEnd(value: string, from: number): number {
  let quote = '';
  for (let index = from; index < value.length; index++) {
    const char = value.charAt(index);
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>' || char === '<') {
      return char === '>' ? index + 1 : index;
    }
  }
  return value.length;
}

function parse_label(value: string): LabelPart[] {
  const root: LabelPart[] = [];
  const stack: Frame[] = [];
  const top = () => stack[stack.length - 1];
  const children = () => top()?.children ?? root;
  let end = 0;
  const search = new RegExp(candidates);
  for (let match = search.exec(value); match; match = search.exec(value)) {
    if (match.index > end) children().push(value.slice(end, match.index));
    end = match[0].startsWith('<') ? angleEnd(value, search.lastIndex) : search.lastIndex;
    search.lastIndex = end;
    const token = value.slice(match.index, end);
    if (literalBreak.test(token) || pseudoBreak.test(token)) {
      children().push({ tag: 'br' });
      continue;
    }
    const delimiter = token[0]!;
    const pair = delimiter === '<' ? rawPair.exec(token) : token.endsWith(delimiter === '[' ? ']' : '}') ? pseudoPair.exec(token) : null;
    const tag = pair ? container(pair[2]!.toLowerCase()) : undefined;
    const frame = top();
    if (!tag || (pair![1] && (tag !== frame?.tag || delimiter !== frame.delimiter))) {
      children().push(token);
    } else if (!pair![1]) {
      // Bound the depth of subsequent tree walks; extreme nesting stays text.
      if (stack.length === 32) return [value];
      stack.push({ tag, start: match.index, children: [], delimiter });
    } else {
      const closed = stack.pop()!;
      if (isList(tag)) {
        const items = closed.children.filter((part) => typeof part !== 'string' || part.trim() !== '');
        if ((stack.length && top()?.tag !== 'li') || !items.every((item): item is ElementPart => typeof item !== 'string' && item.tag === 'li')) {
          children().push(value.slice(closed.start, end));
        } else {
          children().push({ tag, children: items });
        }
      } else if (tag === 'li' && !isList(top()?.tag)) {
        children().push(value.slice(closed.start, end));
      } else {
        children().push({ tag, children: closed.children });
      }
    }
  }
  if (end < value.length) children().push(value.slice(end));
  // An unmatched opening token remains literal, along with its unfinished span.
  const unfinished = stack[0];
  if (unfinished) root.push(value.slice(unfinished.start));
  return root;
}

// Keep normalized labels alongside their source objects without changing the
// public registry, serialized config, or calendar fields. A changed value is
// parsed anew; no user-supplied object is ever accepted as a token tree.
const labelFields = new WeakMap<object, Map<string, { source: string; parts: LabelPart[] }>>();

function label_field(owner: unknown, key: string): LabelPart[] | undefined {
  if (!owner || typeof owner !== 'object' || Array.isArray(owner) || !Object.prototype.hasOwnProperty.call(owner, key)) return undefined;
  const source = (owner as Record<string, unknown>)[`${key}`];
  if (typeof source !== 'string' || source === '') return undefined;
  let fields = labelFields.get(owner);
  const cached = fields?.get(key);
  if (cached?.source === source) return cached.parts;
  if (!fields) labelFields.set(owner, (fields = new Map()));
  const parts = parse_label(source);
  fields.set(key, { source, parts });
  return parts;
}

function ingest_label_fields(owner: unknown): void {
  if (!owner || typeof owner !== 'object' || Array.isArray(owner)) return;
  for (const key of Object.keys(owner)) label_field(owner, key);
}

function ingest_config_labels(config: { label?: unknown; customLabels?: unknown; ty?: unknown; rsvp?: unknown }): void {
  label_field(config, 'label');
  if (typeof config.customLabels === 'string') {
    const source = config.customLabels.trim();
    try {
      config.customLabels = strip_unsafe_keys(JSON.parse(source.startsWith('{') ? source : `{${source}}`));
    } catch {
      config.customLabels = undefined;
    }
  }
  ingest_label_fields(config.customLabels);
  for (const form of [config.ty, config.rsvp]) {
    if (!form || typeof form !== 'object') continue;
    label_field(form, 'headline');
    label_field(form, 'button_label');
    const { fields } = form as { fields?: unknown };
    if (Array.isArray(fields)) for (const field of fields) label_field(field, 'label');
  }
}

function label_parts(value: Label, mode: LabelMode = 'phrasing'): LabelPart[] {
  const parts = typeof value === 'string' ? parse_label(value) : value;
  if (mode === 'flow') return parts;
  const project = (part: LabelPart, output: LabelPart[], nested = false): void => {
    if (typeof part === 'string' || part.tag === 'br') {
      output.push(part);
    } else if (part.tag === 'ol' || part.tag === 'ul') {
      if (mode === 'breaks' && output.length && part.children.length) output.push(' ');
      part.children.forEach((item, index) => {
        if (typeof item === 'string' || item.tag !== 'li') return;
        if (index || (mode === 'phrasing' && nested && output.length)) output.push(mode === 'breaks' ? ' ' : { tag: 'br' });
        for (const child of item.children) project(child, output, true);
      });
      if (mode === 'breaks' && part.children.length) output.push(' ');
    } else if (mode === 'breaks') {
      for (const child of part.children) project(child, output, nested);
    } else {
      const children: LabelPart[] = [];
      for (const child of part.children) project(child, children, true);
      output.push({ tag: part.tag, children });
    }
  };
  const output: LabelPart[] = [];
  for (const part of parts) project(part, output);
  return output;
}

function label_text(value: Label): string {
  const text = (part: LabelPart): string => {
    if (typeof part === 'string') return part;
    if (part.tag === 'br') return ' ';
    const content = part.children.map(text).join('');
    return part.tag === 'li' || isList(part.tag) ? ` ${content} ` : content;
  };
  return label_parts(value, 'flow').map(text).join('').replace(/\s+/g, ' ').trim();
}

// String hosts (SSR and existing PRO templates) emit only fixed tags and escaped text.
function label_html(value: Label, mode: LabelMode = 'phrasing'): string {
  const render = (part: LabelPart): string => {
    if (typeof part === 'string') return escape_html_text(part);
    if (part.tag === 'br') return '<br>';
    const content = part.children.map(render).join('');
    switch (part.tag) {
      case 'strong':
        return '<strong>' + content + '</strong>';
      case 'em':
        return '<em>' + content + '</em>';
      case 'ol':
        return '<ol>' + content + '</ol>';
      case 'ul':
        return '<ul>' + content + '</ul>';
      case 'li':
        return '<li>' + content + '</li>';
    }
  };
  return label_parts(value, mode).map(render).join('');
}

export { ingest_config_labels, ingest_label_fields, label_field, label_html, label_parts, label_text };
export type { Label, LabelMode };
