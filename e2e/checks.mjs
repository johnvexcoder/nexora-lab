// What can be told about a page without knowing what it is for.

const CONTROLS = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'switch', 'radio', 'tab', 'menuitem', 'slider', 'spinbutton', 'option']);

/** Nothing sticks out to the side. */
export async function checkLayout(page) {
  return page.run(() => {
    const wide = document.documentElement.scrollWidth - innerWidth;
    if (wide > 0) return [`the page is ${wide} px too wide`];
    const main = document.querySelector('main');
    // Cut off where nobody can scroll to
    const cut = [...document.querySelectorAll('header button, header a, main button, main a, main input, main select')].filter((el) => {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || (box.right <= innerWidth + 1 && box.left >= -1)) return false;
      for (let up = el.parentElement; up && up !== main && up !== document.body; up = up.parentElement) if (/auto|scroll/.test(getComputedStyle(up).overflowX)) return false;
      return !el.closest('[class*="sr-only"]') && getComputedStyle(el).position !== 'absolute';
    });
    return cut.slice(0, 5).map((el) => `cut off at the side: ${el.getAttribute('aria-label') ?? el.textContent.trim().slice(0, 40)}`);
  });
}

/** Names for screen readers, and text that can be read (WCAG 2.2 AA, 1.1.1, 1.4.3, 2.4.2, 3.1.1, 4.1.2). */
export async function checkAccess(page) {
  const nameless = (await page.tree()).filter((n) => (CONTROLS.has(n.role) || n.role === 'img' || n.role === 'dialog') && !n.name.trim());
  const found = [];
  for (const n of nameless.slice(0, 5)) {
    const { object } = await page.send('DOM.resolveNode', { backendNodeId: n.node });
    const { result } = await page.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { return (this.outerHTML ?? "").slice(0, 160); }', returnByValue: true });
    found.push(`${n.role} without a name: ${result.value}`);
  }
  let seen = await page.run(inPage);
  if (seen.length > 0) {
    // Not what was only on its way in or out
    await page.run(() => new Promise((done) => setTimeout(done, 700)));
    const still = await page.run(inPage);
    seen = seen.filter((problem) => still.includes(problem));
  }
  return [...found, ...seen];
}

function inPage() {
  const found = [];
  if (!document.title.trim()) found.push('no title');
  if (!document.documentElement.lang) found.push('no language');
  const h1 = [...document.querySelectorAll('h1')].filter((h) => h.checkVisibility());
  if (h1.length !== 1) found.push(`${h1.length} main headings: ${h1.map((h) => h.textContent).join(' | ')}`);
  const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
  const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (twice.length) found.push(`the same id twice: ${[...new Set(twice)].join(', ')}`);

  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const known = new Map();
  const parse = (color) => {
    if (!known.has(color)) {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      known.set(color, [r, g, b, a / 255]);
    }
    return known.get(color);
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
  const light = (rgb) => {
    const [r, g, b] = rgb.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const seen = new Set();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node; (node = walk.nextNode()); ) {
    const text = node.data.trim();
    const el = node.parentElement;
    if (!text || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest('svg, script, style, [aria-hidden="true"], [inert], :disabled, [aria-disabled="true"], [data-disabled], .sr-only, .xterm') || el.closest('label')?.control?.disabled) continue;
    const box = el.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) continue;
    const layers = [];
    let opacity = 1;
    let picture = false;
    for (let up = el; up; up = up.parentElement) {
      const style = getComputedStyle(up);
      opacity *= Number(style.opacity);
      if (style.backgroundImage !== 'none') picture = true;
      const color = parse(style.backgroundColor);
      if (color[3] > 0) layers.push(color);
      if (color[3] === 1) break;
    }
    if (picture) continue;
    let under = [255, 255, 255];
    for (const layer of layers.reverse()) under = over(layer, under);
    const style = getComputedStyle(el);
    const ink = parse(style.color);
    const shown = over([ink[0], ink[1], ink[2], ink[3] * opacity], under);
    const [a, b] = [light(shown), light(under)].sort((x, y) => y - x);
    const ratio = (a + 0.05) / (b + 0.05);
    const size = parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    if (ratio >= (large ? 3 : 4.5) - 0.005) continue;
    const hex = (rgb) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    const what = `${ratio.toFixed(2)}:1 for ${hex(shown)} on ${hex(under)}`;
    if (seen.has(what)) continue;
    seen.add(what);
    found.push(`hard to read, ${what}: "${text.slice(0, 40)}"`);
  }
  return found;
}
