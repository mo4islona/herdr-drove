// Elements that keep their children and click actions, and ignore every style call.
function element() {
  const el = { children: [], click: null, id: null };

  const proxy = new Proxy(el, {
    get(target, name) {
      if (name === "node") return target;
      if (name === "when") return (condition, build) => (condition ? build(proxy) : proxy);

      return (...args) => {
        if (name === "id") target.id = args[0];
        if (name === "child") target.children.push(args[0]);
        if (name === "children") target.children.push(...args[0]);
        if (name === "on_click") target.click = args[0];
        return proxy;
      };
    },
  });
  return proxy;
}

const nodeOf = (el) => (typeof el === "object" ? el.node : null);

/** Every text in a rendered tree, in order. */
export function textsOf(el) {
  const node = nodeOf(el);
  return node ? node.children.flatMap(textsOf) : [String(el)];
}

/** Clicks the element with this id. */
export function click(el, id, cx) {
  const find = (e) => {
    const node = nodeOf(e);
    if (!node) return null;
    if (node.id === id) return node;
    for (const child of node.children) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };

  const node = find(el);
  if (!node?.click) throw new Error(`No element to click: ${id}`);
  node.click({}, cx);
}

export const div = element;
export const svg = element;
export const image = element;
export const v_flex = element;
export const h_flex = element;
export const TextView = { markdown: (_id, text) => element().child(text) };
export const Input = { new: element };
export const Popup = { new: element };

// Text field states keep only their value.
function fieldState({ value = "" } = {}) {
  let current = value;
  return { value: () => current, set_value: (v) => { current = v; }, on: () => {}, focus: () => {}, blur: () => {} };
}
export const InputState = { new: fieldState };
export const TextareaState = { new: fieldState };
export const Textarea = { new: element };
export const ScrollHandle = { new: () => ({ scroll_to_item: () => {} }) };
