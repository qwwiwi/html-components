#!/usr/bin/env node
// Carousel generator: content.json -> 01.png ... NN.png (1080x1440) + contact.png.
// The page layouts live in components/carousel/*.html; this script only fills their data-slot elements.
import {existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WIDTH = 1080;
const HEIGHT = 1440;

// Character limits per page type. Vertical fit is verified after rendering as well.
const COMMON = {section: 24};
export const LIMITS = {
  cover: {...COMMON, value: 10, unit: 4, phrase: 40, caption: 70, accent: 50},
  number: {...COMMON, value: 10, unit: 4, phrase: 40, caption: 80, accent: 50, note: 150},
  'number-photo': {...COMMON, value: 10, unit: 4, phrase: 40, caption: 70, accent: 50, note: 130},
  'screenshot-card': {...COMMON, phrase: 40, note: 110, cardTitle: 24, cardText: 110, chip: 18},
  polaroids: {...COMMON, phrase: 40, note: 80, polText: 110, polLabel: 14},
  'list-3': {...COMMON, phrase: 40, note: 90, itemTitle: 36, itemText: 70},
  closing: {...COMMON, phrase: 60, note: 90, signName: 20, signChannel: 30},
};

// Content fields each page type renders, besides type, theme and section.
const PAGE_FIELDS = {
  cover: ['value', 'unit', 'phrase', 'caption', 'accent', 'photo'],
  number: ['value', 'unit', 'phrase', 'caption', 'accent', 'note'],
  'number-photo': ['value', 'unit', 'phrase', 'caption', 'accent', 'note', 'photo'],
  'screenshot-card': ['phrase', 'card', 'note'],
  polaroids: ['phrase', 'polaroids', 'note'],
  'list-3': ['phrase', 'items', 'note'],
  closing: ['phrase', 'note', 'signName', 'signChannel', 'photo'],
};

export class ContentError extends Error {}

/** Keep short Russian words, numbers and dashes from being stranded at a line end. */
export function typograf(text) {
  return text
    .replace(/(?<=^|[\s(«])(?!(?:же|ли|бы)\s)([а-яё]{1,2}|для|без|при|над|под|про)\s+/giu, '$1\u00a0')
    .replace(/\s+(же|ли|бы)(?=[\s.,?!]|$)/gu, '\u00a0$1')
    .replace(/\s+–/gu, '\u00a0–')
    .replace(/(\d)\s+(?=[а-яё%])/giu, '$1\u00a0')
    .replace(/Claude Code/g, 'Claude\u00a0Code')
    // no break after the hyphen in «по-моему», «из-за», «AI-энтузиаста»
    .replace(/(?<!\p{L})(\p{L}{1,3})-(?=\p{L})/gu, '$1-\u2060')
    // no lonely last word: glue the final two words when both are short
    .replace(/(?<=[\s\u00a0][^\s\u00a0]{4,9}) (?=[^\s\u00a0]{4,10}[.?!»)]*$)/u, '\u00a0');
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFraction = v => typeof v === 'number' && v >= 0 && v <= 1;

/** Validate the content object; returns a list of human-readable problems. */
export function validate(content) {
  const errors = [];
  if (!isObject(content) || !Array.isArray(content.pages) || content.pages.length === 0) return ['pages: нужен непустой массив'];
  if (content.pages.length > 10) errors.push(`pages: в альбоме Telegram не больше 10 картинок, сейчас ${content.pages.length}`);
  content.pages.forEach((page, i) => {
    const at = `страница ${i + 1}`;
    const limits = LIMITS[page?.type];
    if (!limits) {
      errors.push(`${at}: неизвестный type «${page?.type}», допустимы ${Object.keys(LIMITS).join(', ')}`);
      return;
    }
    const check = (name, value, limit) => {
      if (value === undefined) return;
      if (typeof value !== 'string' || value === '') errors.push(`${at}: ${name} – нужна непустая строка`);
      else if ([...value].length > limit) errors.push(`${at}: ${name} – ${[...value].length} знаков, предел ${limit}`);
    };
    // misspelled keys would otherwise be dropped without a word
    const onlyKeys = (name, object, allowed) => {
      for (const key of Object.keys(object)) if (!allowed.includes(key)) errors.push(`${at}: неизвестное поле ${name}${key}`);
    };
    const image = (name, src) => {
      if (src !== undefined && (typeof src !== 'string' || src === '')) errors.push(`${at}: ${name} – нужен путь к картинке`);
    };
    onlyKeys('', page, ['type', 'theme', ...PAGE_FIELDS[page.type], ...Object.keys(COMMON)]);
    for (const key of ['section', 'value', 'unit', 'phrase', 'caption', 'accent', 'signName', 'signChannel']) {
      if (key in limits) check(key, page[key], limits[key]);
    }
    if (page.section === undefined) errors.push(`${at}: нет section`);
    if (page.theme !== undefined && !['dark', 'light'].includes(page.theme)) errors.push(`${at}: theme – dark или light`);
    if (page.note !== undefined && 'note' in limits) {
      if (!Array.isArray(page.note) || page.note.length > 2 || page.note.some(p => typeof p !== 'string' || !p)) {
        errors.push(`${at}: note – массив из одной-двух строк`);
      } else check('note', page.note.join(' '), limits.note);
    }
    if (['cover', 'number', 'number-photo'].includes(page.type) && !page.value === !page.phrase) {
      errors.push(`${at}: нужно ровно одно из value (число) или phrase (фраза)`);
    }
    if (['screenshot-card', 'polaroids', 'list-3', 'closing'].includes(page.type) && !page.phrase) errors.push(`${at}: нет phrase`);
    const photo = page.photo;
    if (photo !== undefined && PAGE_FIELDS[page.type].includes('photo')) {
      if (!isObject(photo) || typeof photo.src !== 'string' || photo.src === '') errors.push(`${at}: photo – объект с путём src`);
      else {
        onlyKeys('photo.', photo, ['src', 'focus', 'zoom', 'face']);
        const {focus, zoom, face} = photo;
        if (focus !== undefined && !(Array.isArray(focus) && focus.length === 2 && focus.every(isFraction))) {
          errors.push(`${at}: photo.focus – два числа от 0 до 1`);
        }
        if (zoom !== undefined && !(typeof zoom === 'number' && zoom >= 1 && zoom <= 4)) errors.push(`${at}: photo.zoom – число от 1 до 4`);
        if (face !== undefined && !(Array.isArray(face) && face.length === 4 && face.every(isFraction) && face[0] < face[2] && face[1] < face[3])) {
          errors.push(`${at}: photo.face – четыре доли кадра от 0 до 1: лево, верх, право, низ`);
        }
      }
    }
    if (page.type === 'screenshot-card') {
      const card = page.card;
      if (!isObject(card) || (!card.text && !card.image)) errors.push(`${at}: card – нужен text или image`);
      else {
        onlyKeys('card.', card, ['title', 'text', 'image', 'chips']);
        check('card.title', card.title, limits.cardTitle);
        check('card.text', card.text, limits.cardText);
        image('card.image', card.image);
        if (card.chips !== undefined && (!Array.isArray(card.chips) || card.chips.length > 3)) errors.push(`${at}: card.chips – массив не больше 3`);
        else (card.chips ?? []).forEach(c => check('card.chips', c, limits.chip));
      }
    }
    if (page.type === 'polaroids') {
      const pols = page.polaroids;
      if (!Array.isArray(pols) || pols.length !== 2 || !pols.every(isObject)) errors.push(`${at}: polaroids – ровно две рамки`);
      else pols.forEach(p => {
        onlyKeys('polaroids.', p, ['text', 'label', 'image']);
        if (!p.text && !p.image) errors.push(`${at}: polaroids – нужен text или image`);
        check('polaroids.text', p.text, limits.polText);
        check('polaroids.label', p.label, limits.polLabel);
        image('polaroids.image', p.image);
      });
    }
    if (page.type === 'list-3') {
      const items = page.items;
      if (!Array.isArray(items) || items.length < 2 || items.length > 3 || !items.every(isObject)) errors.push(`${at}: items – два или три пункта`);
      else items.forEach(item => {
        onlyKeys('items.', item, ['n', 'title', 'text']);
        check('items.n', item.n, 3);
        check('items.title', item.title, limits.itemTitle);
        check('items.text', item.text, limits.itemText);
        if (!item.n || !item.title) errors.push(`${at}: items – нужны n и title`);
      });
    }
  });
  return errors;
}

async function loadPlaywright() {
  const dirs = [process.env.PLAYWRIGHT_DIR, '/opt/homebrew/lib/node_modules/playwright', '/usr/local/lib/node_modules/playwright'];
  for (const dir of dirs) {
    if (dir && existsSync(join(dir, 'index.mjs'))) return import(pathToFileURL(join(dir, 'index.mjs')).href);
  }
  try {
    return await import('playwright');
  } catch {
    throw new Error('Playwright не найден: задайте PLAYWRIGHT_DIR (каталог пакета playwright)');
  }
}

function dataUri(path) {
  const types = {'.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2'};
  const type = types[extname(path).toLowerCase()];
  if (!type) throw new ContentError(`неподдерживаемый формат файла: ${path}`);
  if (!existsSync(path)) throw new ContentError(`нет файла: ${path}`);
  return `data:${type};base64,${readFileSync(path).toString('base64')}`;
}

function fontsCss() {
  const css = readFileSync(join(ROOT, 'fonts', 'fonts.css'), 'utf-8');
  return css.replace(/url\(([^)]+\.woff2)\)/g, (_, name) => `url(${dataUri(join(ROOT, 'fonts', name))})`);
}

/** Refuse to run when an output file would land on one of the input pictures. */
function assertInputsSafe(pages, baseDir, outDir) {
  const outputs = new Set([...pages.map((_, i) => `${String(i + 1).padStart(2, '0')}.png`), 'contact.png'].map(n => resolve(outDir, n)));
  for (const page of pages) {
    for (const src of [page.photo?.src, page.card?.image, ...(page.polaroids ?? []).map(p => p.image)]) {
      if (src !== undefined && outputs.has(resolve(baseDir, src))) {
        throw new ContentError(`картинка «${src}» совпадает с именем результата и была бы перезаписана – переименуйте её или задайте --out`);
      }
    }
  }
}

/** Turn a page of content.json into the flat payload the browser side fills in. */
function payload(page, index, total, baseDir) {
  const t = v => (v === undefined ? undefined : typograf(v));
  const img = src => (src === undefined ? undefined : dataUri(resolve(baseDir, src)));
  const num = n => String(n).padStart(2, '0');
  return {
    theme: ['cover', 'number-photo', 'closing'].includes(page.type) ? 'dark' : page.theme,
    text: {
      section: t(page.section), page: `${num(index + 1)} / ${num(total)}`,
      value: page.value, unit: page.unit, phrase: t(page.phrase), 'sign-name': page.signName, 'sign-channel': page.signChannel,
      'card-title': page.card?.title, 'card-text': t(page.card?.text),
    },
    caption: t(page.caption),
    accent: t(page.accent),
    note: page.note?.map(typograf),
    chips: page.card?.chips,
    shot: img(page.card?.image),
    pols: page.polaroids?.map(p => ({text: t(p.text), label: p.label, image: img(p.image)})),
    items: page.items?.map(i => ({n: i.n, title: t(i.title), text: t(i.text)})),
    photo: page.photo ? {src: img(page.photo.src), focus: page.photo.focus ?? [0.5, 0.5], zoom: page.photo.zoom ?? 1, face: page.photo.face} : undefined,
  };
}

// Runs in the browser: fill slots, place the photo, shrink long numbers, then report layout problems.
async function fillAndCheck({data, width, height}) {
  const canvas = document.querySelector('[data-theme]');
  const $ = (sel, root = canvas) => root.querySelector(sel);
  const slot = name => $(`[data-slot="${name}"]`);
  const set = (el, value) => {
    if (!el) return;
    if (value === undefined) { el.remove(); return; }
    el.hidden = false;
    el.textContent = value;
  };
  if (data.theme) canvas.dataset.theme = data.theme;

  for (const [name, value] of Object.entries(data.text)) set(slot(name), value);
  const num = slot('num');
  if (num && data.text.value === undefined) num.remove();
  for (const name of ['caption', 'accent']) {
    const el = slot(name);
    if (!el) continue;
    if (data[name] === undefined) el.remove();
    else (el.querySelector('span') ?? el).textContent = data[name];
  }
  const note = slot('note');
  if (note) {
    if (!data.note) note.remove();
    else {
      note.hidden = false;
      note.replaceChildren(...data.note.map(line => Object.assign(document.createElement('p'), {textContent: line})));
    }
  }
  if (slot('card-title') === null && $('.bar')) $('.bar').remove();
  const chips = slot('chips');
  if (chips) {
    if (!data.chips?.length) chips.remove();
    else chips.replaceChildren(...data.chips.map(c => Object.assign(document.createElement('span'), {className: 'chip', textContent: c})));
  }
  const shot = slot('shot');
  if (shot) {
    if (!data.shot) shot.remove();
    else { shot.src = data.shot; shot.hidden = false; }
  }
  if (data.pols) {
    const pols = slot('pols');
    pols.dataset.kind = data.pols.every(p => p.image) ? 'image' : 'text';
    [...pols.children].forEach((fig, i) => {
      const p = data.pols[i];
      set(fig.querySelector('.ptext'), p.text);
      const image = fig.querySelector('.pimg');
      if (p.image) { image.src = p.image; image.hidden = false; } else image.remove();
      if (p.label === undefined) fig.querySelector('.plbl').remove();
      else fig.querySelector('.plbl span').textContent = p.label;
    });
  }
  if (data.items) {
    const list = slot('items');
    const template = list.children[0];
    list.replaceChildren(...data.items.map(item => {
      const li = template.cloneNode(true);
      set(li.querySelector('.n'), item.n);
      set(li.querySelector('.t'), item.title);
      set(li.querySelector('.d'), item.text);
      return li;
    }));
  }

  const box = canvas.getBoundingClientRect();
  let face = null;
  const holder = $('[data-photo]');
  if (holder && data.photo) {
    const image = new Image();
    image.src = data.photo.src;
    await image.decode();
    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight) * data.photo.zoom;
    const w = image.naturalWidth * scale;
    const h = image.naturalHeight * scale;
    const clamp = (v, min) => Math.min(0, Math.max(min, v));
    const left = clamp(width / 2 - data.photo.focus[0] * w, width - w);
    const top = clamp(height / 2 - data.photo.focus[1] * h, height - h);
    image.alt = '';
    Object.assign(image.style, {left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${h}px`});
    holder.append(image);
    const f = data.photo.face;
    if (f) face = {left: left + f[0] * w, top: top + f[1] * h, right: left + f[2] * w, bottom: top + f[3] * h};
  }
  await Promise.all([...canvas.querySelectorAll('img')].map(i => i.decode()));
  await document.fonts.ready;

  const errors = [];
  const warnings = [];
  const bd = $('.bd');
  const safe = {left: 80, top: 80, right: width - 80, bottom: height - 80};

  const phrase = slot('phrase');
  if (phrase && data.text.phrase !== undefined) {
    let size = parseFloat(getComputedStyle(phrase).fontSize);
    const tooBig = () => phrase.scrollWidth > phrase.clientWidth + 1 || phrase.offsetHeight > size * 1.02 * 3 + 4;
    while (tooBig() && size > 72) phrase.style.setProperty('--phrase', String(size -= 4));
    if (tooBig()) errors.push('phrase не помещается в три строки – сократите');
  }
  const big = slot('num');
  if (big) {
    let size = 260;
    big.style.setProperty('--num', String(size));
    const right = () => big.lastElementChild.getBoundingClientRect().right - box.left;
    while (right() > safe.right && size > 80) big.style.setProperty('--num', String(size -= 4));
    if (right() > safe.right) errors.push('число не помещается по ширине – сократите value или unit');
    else if (size < 180) warnings.push(`число уменьшено до ${size} px (меньше 180) – лучше сократить value или unit`);
  }

  const blocks = [...bd.children].filter(el => el.getClientRects().length);
  const header = $('.hd').getBoundingClientRect();
  if (blocks.length) {
    const first = blocks[0].getBoundingClientRect().top;
    const last = blocks.at(-1).getBoundingClientRect().bottom - box.top;
    if (first < header.bottom + 24) errors.push(`текст не помещается по высоте: налезает на шапку на ${Math.ceil(header.bottom + 24 - first)} px`);
    if (last > safe.bottom + 1) errors.push(`текст не помещается по высоте: выходит за нижнее поле на ${Math.ceil(last - safe.bottom)} px`);
  }

  const walker = document.createTreeWalker(canvas, NodeFilter.SHOW_TEXT);
  let minFont = Infinity;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim()) continue;
    const parent = node.parentElement;
    if (!parent.getClientRects().length) continue;
    const size = parseFloat(getComputedStyle(parent).fontSize);
    minFont = Math.min(minFont, size);
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].map(r => ({left: r.left - box.left, right: r.right - box.left, top: r.top - box.top, bottom: r.bottom - box.top}));
    const label = node.textContent.trim().slice(0, 30);
    if (rects.some(r => r.left < safe.left - 14 || r.right > safe.right + 14)) errors.push(`текст у края холста: «${label}»`);
    if (face && rects.some(r => r.left < face.right && r.right > face.left && r.top < face.bottom && r.bottom > face.top)) {
      errors.push(`текст закрывает лицо: «${label}»`);
    }
  }
  if (minFont < 40) errors.push(`шрифт меньше 40 px: ${minFont.toFixed(1)}`);
  for (const el of canvas.querySelectorAll('.cap,.acc,.note p,.ptext,.ctext,.t,.d,.sec,.chip')) {
    if (el.clientWidth && el.scrollWidth > el.clientWidth + 1) errors.push(`слово не помещается: «${el.textContent.slice(0, 30)}»`);
  }
  return {errors, warnings, numberSize: big ? Number(big.style.getPropertyValue('--num')) : null, minFont};
}

async function contactSheet(browser, shots) {
  const [w, h, gap, cols] = [432, 576, 20, Math.min(5, shots.length)];
  const rows = Math.ceil(shots.length / cols);
  const page = await browser.newPage({viewport: {width: cols * w + (cols + 1) * gap, height: rows * h + (rows + 1) * gap}});
  const imgs = shots.map(b => `<img src="data:image/png;base64,${b.toString('base64')}" width="${w}" height="${h}" alt="">`).join('');
  await page.setContent(`<body style="margin:0;background:#8A8D7E;display:grid;grid-template-columns:repeat(${cols},${w}px);gap:${gap}px;padding:${gap}px">${imgs}</body>`);
  await page.evaluate(() => Promise.all([...document.images].map(i => i.decode())));
  const sheet = await page.screenshot({fullPage: true});
  await page.close();
  return sheet;
}

/**
 * Render a carousel. Nothing is written unless every page passes the layout checks.
 * @returns {Promise<{files: string[], pages: object[], warnings: string[]}>}
 */
export async function renderCarousel(contentPath, outDir = dirname(resolve(contentPath))) {
  let content;
  try {
    content = JSON.parse(readFileSync(contentPath, 'utf-8'));
  } catch (error) {
    throw new ContentError(`не читается ${contentPath}: ${error.message}`);
  }
  const invalid = validate(content);
  if (invalid.length) throw new ContentError(invalid.join('\n'));
  const baseDir = dirname(resolve(contentPath));
  assertInputsSafe(content.pages, baseDir, outDir);
  const total = content.pages.length;
  const payloads = content.pages.map((p, i) => payload(p, i, total, baseDir));
  const fonts = fontsCss();

  const {chromium} = await loadPlaywright();
  const browser = await chromium.launch();
  try {
    const shots = [];
    const reports = [];
    const errors = [];
    const warnings = [];
    for (const [i, page] of content.pages.entries()) {
      const component = readFileSync(join(ROOT, 'components', 'carousel', `${page.type}.html`), 'utf-8').replace(/^\s*<!--[\s\S]*?-->\s*/, '');
      const tab = await browser.newPage({viewport: {width: WIDTH, height: HEIGHT}});
      await tab.setContent(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><style>${fonts}</style>
<style>body{margin:0;width:${WIDTH}px}body>div{max-width:none!important}</style></head><body>${component}</body></html>`);
      let report;
      try {
        report = await tab.evaluate(fillAndCheck, {data: payloads[i], width: WIDTH, height: HEIGHT});
      } catch (error) {
        if (!error.message.includes('EncodingError')) throw error;
        throw new ContentError(`страница ${i + 1}: картинка не читается – файл повреждён или это не изображение`);
      }
      errors.push(...report.errors.map(e => `страница ${i + 1}: ${e}`));
      warnings.push(...report.warnings.map(e => `страница ${i + 1}: ${e}`));
      reports.push(report);
      shots.push(await tab.locator('[data-theme]').screenshot());
      await tab.close();
    }
    if (errors.length) throw new ContentError(errors.join('\n'));
    mkdirSync(outDir, {recursive: true});
    // never delete: a leftover page from a longer run is only reported
    const stale = readdirSync(outDir).filter(n => /^\d\d\.png$/.test(n) && Number(n.slice(0, 2)) > total).sort();
    if (stale.length) warnings.push(`в каталоге остались файлы не из этой карусели: ${stale.join(', ')}`);
    const files = shots.map((shot, i) => {
      const file = join(outDir, `${String(i + 1).padStart(2, '0')}.png`);
      writeFileSync(file, shot);
      return file;
    });
    const sheet = join(outDir, 'contact.png');
    writeFileSync(sheet, await contactSheet(browser, shots));
    return {files: [...files, sheet], pages: reports, warnings};
  } finally {
    await browser.close();
  }
}

async function main(argv) {
  const args = argv.slice(2);
  const at = args.indexOf('--out');
  const out = at >= 0 ? args.splice(at, 2)[1] : undefined;
  if (args.length !== 1 || (at >= 0 && !out)) {
    process.stderr.write('Использование: node carousel/generate.mjs <content.json> [--out <каталог>]\n');
    return 2;
  }
  try {
    const {files, warnings} = await renderCarousel(args[0], out);
    for (const w of warnings) process.stderr.write(`предупреждение: ${w}\n`);
    process.stdout.write(`${files.join('\n')}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof ContentError)) throw error;
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv);
