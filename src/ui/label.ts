import { label_parts } from '../core/label';
import type { Label, LabelMode } from '../core/label';

// A fresh fragment works for both imperative DOM and Lit child bindings.
function label_node(value: Label, mode: LabelMode = 'phrasing'): DocumentFragment {
  const append = (parent: Element | DocumentFragment, parts: ReturnType<typeof label_parts>) => {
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
  append(fragment, label_parts(value, mode));
  return fragment;
}

export { label_node };
