import { escape_html_text } from './text';

type Container = 'strong' | 'em' | 'ol' | 'ul' | 'li';
type ElementPart = { tag: Container; children: LabelPart[] };
type LabelPart = string | { tag: 'br' } | ElementPart;
type Frame = ElementPart & { start: number; delimiter: string };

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

function parse_label(value: string, flow = false): LabelPart[] {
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
        } else if (flow) {
          children().push({ tag, children: items });
        } else {
          // Controls and paragraphs may contain phrasing content only.
          items.forEach((item, index) => {
            if (index || (stack.length && children().length)) children().push({ tag: 'br' });
            for (const part of item.children) children().push(part);
          });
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

function label_text(value: string): string {
  const text = (part: LabelPart): string => {
    if (typeof part === 'string') return part;
    if (part.tag === 'br') return ' ';
    const content = part.children.map(text).join('');
    return part.tag === 'li' || isList(part.tag) ? ` ${content} ` : content;
  };
  return parse_label(value, true).map(text).join('').replace(/\s+/g, ' ').trim();
}

// String hosts (SSR and existing PRO templates) emit only fixed tags and escaped text.
function label_html(value: string, flow = false): string {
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
  return parse_label(value, flow).map(render).join('');
}

export { label_html, label_text, parse_label };
