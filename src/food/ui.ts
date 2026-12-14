import type { Quantity } from './model';

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K, options: { text?: string; className?: string } = {},
) {
  const node = document.createElement(tag);
  if (options.text) node.textContent = options.text;
  if (options.className) node.className = options.className;
  return node;
}

export function button(text: string, action: () => void, className = 'food-button') {
  const node = element('button', { text, className });
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

export function option(label: string, value: string) {
  const node = element('option', { text: label });
  node.value = value;
  return node;
}

export function translate(root: HTMLElement) {
  const de = root.dataset.locale === 'de';
  return (german: string, english: string) => de ? german : english;
}

export function quantityLabel(locale: string, { amount, unit }: Quantity) {
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  const suffix = unit === 'pcs' ? (locale.startsWith('de') ? 'Stk.' : amount === 1 ? 'pc' : 'pcs') : unit;
  return amount > 0 && amount < 0.001 ? `< ${format.format(0.001)} ${suffix}` : `${format.format(amount)} ${suffix}`;
}

export function report(node: HTMLElement, message: string, error = false) {
  node.textContent = message;
  node.classList.toggle('food-error', error);
}

export function enhanceDialogs(root: HTMLElement) {
  root.querySelectorAll<HTMLDialogElement>('dialog').forEach(dialog => {
    dialog.querySelector('[data-close]')?.addEventListener('click', () => dialog.close());
  });
}

