// Small helpers shared by both pages.

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'style') node.style.cssText = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && !key.startsWith('aria')) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

export async function api(path, { method = 'GET', json, form, signal } = {}) {
  let response;
  try {
    response = await fetch(`/api/cars${path}`, {
      method, signal,
      headers: { 'X-CCW': '1', ...(json !== undefined && { 'Content-Type': 'application/json' }) },
      body: json !== undefined ? JSON.stringify(json) : form,
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error("Can't reach the server. Check your connection and try again.");
  }
  if (response.status === 204) return null;
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error ?? `The server answered with an error (${response.status}).`);
  return body;
}

export const formOf = (name, blob, filename = name) => {
  const form = new FormData();
  form.append(name, blob, filename);
  return form;
};

export function toast(message, { bad = false } = {}) {
  const node = el('p', { class: `toast pointer-events-auto max-w-lg px-4 py-2.5 font-medium text-white ${bad ? 'bg-stop' : 'bg-ink'}` }, message);
  $('#toasts').append(node);
  setTimeout(() => node.remove(), bad ? 7000 : 3200);
}

/** Buttons in a [data-choice] group act as one control. */
export function press(group, value) {
  for (const b of $$('button[value]', group)) b.setAttribute('aria-pressed', String(b.value === String(value)));
}

export function chip({ name, color, color2, finish = 'gloss', pressed = false, onclick }) {
  const film = color2 && finish === 'shift' ? `linear-gradient(135deg, ${color} 25%, ${color2})` : color;
  return el('button', {
    type: 'button', class: `chip finish-${finish}`, style: `--film:${film}`, title: name,
    'aria-label': name, 'aria-pressed': String(pressed), onclick,
  });
}
