import { escape_html_text } from './text';

type Container = 'strong' | 'em' | 'ol' | 'ul' | 'li';
type ElementPart = { tag: Container; children: LabelPart[] };
type LabelPart = string | { tag: 'br' } | ElementPart;
type Frame = ElementPart & { start: number; marker: string };
type Label = string | LabelPart[];
type LabelPack = Record<string, LabelPart[] | undefined>;
type LabelMode = 'phrasing' | 'flow' | 'breaks';

// Only exact forms can produce elements. No HTML interpretation or entity decoding.
const literalBreak = /^<br\s*\/?>$/i;
const pseudoBreak = /^(?:\[br\s?\/?\]|\{br\s?\/?\})$/i;
const rawPair = /^<(\/?)(b|i|strong|ol|li)>$/i;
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

// Rejected spans stay literal except for standalone breaks. Consume whole angle
// tokens even if a bracket in an attribute ended the pseudo candidate early.
function append_literal(parts: LabelPart[], value: string, start: number, end: number): number {
  const search = /<\/?[a-z]/iy;
  for (let index = start; index < end;) {
    search.lastIndex = index;
    if (!search.test(value)) {
      index++;
      continue;
    }
    const tagEnd = angleEnd(value, search.lastIndex);
    end = Math.max(end, tagEnd);
    if (literalBreak.test(value.slice(index, tagEnd))) {
      if (start < index) parts.push(value.slice(start, index));
      parts.push({ tag: 'br' });
      start = tagEnd;
    }
    index = tagEnd;
  }
  if (start < end) parts.push(value.slice(start, end));
  return end;
}

function parse_label(value: string): LabelPart[] {
  const root: LabelPart[] = [];
  const stack: Frame[] = [];
  const top = () => stack[stack.length - 1];
  const children = () => top()?.children ?? root;
  let end = 0;
  const search = /<\/?[a-z]|\[[^\][\r\n]*\]|\{[^{}\r\n]*\}/gi;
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
    const name = pair?.[2]?.toLowerCase() ?? '';
    const tag = container(name);
    const marker = delimiter + name;
    const frame = top();
    if (!tag || (pair![1] && marker !== frame?.marker)) {
      if (delimiter === '<' || !token.includes('<')) children().push(token);
      else {
        end = append_literal(children(), value, match.index, end);
        search.lastIndex = end;
      }
    } else if (!pair![1]) {
      // Bound the depth of subsequent tree walks; extreme nesting stays text.
      if (stack.length === 32) {
        root.length = 0;
        append_literal(root, value, 0, value.length);
        return root;
      }
      stack.push({ tag, start: match.index, children: [], marker });
    } else {
      const closed = stack.pop()!;
      if (isList(tag)) {
        const items = closed.children.filter((part) => typeof part !== 'string' || part.trim() !== '');
        if ((stack.length && top()?.tag !== 'li') || !items.every((item): item is ElementPart => typeof item !== 'string' && item.tag === 'li')) {
          append_literal(children(), value, closed.start, end);
        } else {
          children().push({ tag, children: items });
        }
      } else if (tag === 'li' && !isList(top()?.tag)) {
        append_literal(children(), value, closed.start, end);
      } else {
        children().push({ tag, children: closed.children });
      }
    }
  }
  if (end < value.length) children().push(value.slice(end));
  // An unmatched opening token does not apply formatting to its unfinished span.
  const unfinished = stack[0];
  if (unfinished) append_literal(root, value, unfinished.start, value.length);
  return root;
}

function compile_label(value: unknown): LabelPart[] | undefined {
  return typeof value === 'string' && value !== '' ? parse_label(value) : undefined;
}

function compile_label_pack(values: unknown): LabelPack {
  const pack: LabelPack = Object.create(null) as LabelPack;
  if (values && typeof values === 'object' && !Array.isArray(values)) {
    for (const [key, value] of Object.entries(values)) pack[`${key}`] = compile_label(value);
  }
  return pack;
}

function label_parts(value: Label, mode: LabelMode = 'phrasing'): LabelPart[] {
  const parts = typeof value === 'string' ? [value] : value;
  if (mode === 'flow') return parts;
  const project = (part: LabelPart): LabelPart[] => {
    if (typeof part === 'string' || part.tag === 'br') return [part];
    const children = part.children.flatMap(project);
    if (isList(part.tag)) return children.length ? [' ', ...children] : [];
    if (part.tag === 'li') return [...children, ' '];
    return mode === 'breaks' ? children : [{ tag: part.tag, children }];
  };
  return parts.flatMap(project);
}

function label_text(value: Label): string {
  return label_parts(value, 'breaks')
    .map((part) => (typeof part === 'string' ? part : ' '))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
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

export { compile_label, compile_label_pack, label_html, label_parts, label_text };
export type { Label, LabelMode, LabelPack };
