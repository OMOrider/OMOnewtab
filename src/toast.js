/* 页内 Toast 堆栈：提示 / 错误 / 删除撤销。 */
import { el } from './utils.js';
import { TOAST_MS } from './config.js';

export function showToast(message, opts) {
  opts = opts || {};
  const stack = el('toastStack');
  const box = document.createElement('div');
  box.className = 'toast' + (opts.type ? ' toast-' + opts.type : '');
  box.setAttribute('role', opts.type === 'error' ? 'alert' : 'status');
  const text = document.createElement('span');
  text.className = 'toast-text';
  text.textContent = message;
  box.appendChild(text);
  let timer = null;
  const close = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (box.parentElement) box.parentElement.removeChild(box);
  };
  if (opts.actionLabel && typeof opts.onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = opts.actionLabel;
    btn.addEventListener('click', () => { close(); opts.onAction(); });
    box.appendChild(btn);
  }
  stack.appendChild(box);
  timer = setTimeout(close, opts.duration || TOAST_MS);
  return close;
}
