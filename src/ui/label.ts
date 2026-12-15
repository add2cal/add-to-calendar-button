import { parse_label } from '../core/label';

// A fresh fragment works for both imperative DOM and Lit child bindings.
function label_node(value: string, flow = false): DocumentFragment {
  const append = (parent: Element | DocumentFragment, parts: ReturnType<typeof parse_label>) => {
    for (const part of parts) {
      if (typeof part === 'string') {
        parent.append(part);
      } else {
        const element = document.createElement(part.tag);
        if (part.tag !== 'br') append(element, part.children);
        parent.append(element);
      }
    }
  };
  const fragment = document.createDocumentFragment();
  append(fragment, parse_label(value, flow));
  return fragment;
}

export { label_node };
