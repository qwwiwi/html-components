// Integration tests of the carousel generator: real Chromium, real component files.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ContentError, renderCarousel, validate} from './generate.mjs';

const example = JSON.parse(readFileSync(new URL('./examples/cherny/content.json', import.meta.url), 'utf-8'));
const size = file => {
  const png = readFileSync(file);
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
};

async function inTemp(content, run) {
  const dir = mkdtempSync(join(tmpdir(), 'carousel-'));
  try {
    writeFileSync(join(dir, 'content.json'), JSON.stringify(content));
    await run(join(dir, 'content.json'), join(dir, 'out'));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

test('the committed example is valid and its post fits the limit', () => {
  assert.deepEqual(validate(example), []);
  const post = readFileSync(new URL('./examples/cherny/post.txt', import.meta.url), 'utf-8').trim();
  assert.ok(post.length <= 900, `post.txt is ${post.length} characters`);
});

test('content over the limits is rejected with the page number', () => {
  const page = {type: 'number', section: 'Раздел', value: '5', phrase: 'и фраза', caption: 'а'.repeat(81)};
  const errors = validate({pages: [page]});
  assert.ok(errors.some(e => e.startsWith('страница 1: caption')));
  assert.ok(errors.some(e => e.includes('ровно одно из value')));
  assert.ok(validate({pages: Array(11).fill({type: 'number', section: 'Раздел', value: '5'})}).some(e => e.includes('не больше 10')));
});

test('malformed input is reported, not thrown as a TypeError', () => {
  const base = {type: 'screenshot-card', section: 'Раздел', phrase: 'Фраза'};
  const bad = [
    [{...base, card: {text: 'а', chips: 'CI'}}, /card\.chips/],
    [{type: 'list-3', section: 'Раздел', phrase: 'Фраза', items: [null, null]}, /items/],
    [{type: 'polaroids', section: 'Раздел', phrase: 'Фраза', polaroids: [null, null]}, /polaroids/],
    [{type: 'closing', section: 'Раздел', phrase: 'Вопрос?', photo: 'a.jpg'}, /photo – объект/],
    [{type: 'closing', section: 'Раздел', phrase: 'Вопрос?', photo: {src: 'a.jpg', face: {}}}, /photo\.face/],
    [{type: 'closing', section: 'Раздел', phrase: 'Вопрос?', photo: {src: 'a.jpg', zoom: 0.6}}, /photo\.zoom/],
    [{type: 'number', section: 'Раздел', value: '5', notes: ['а']}, /неизвестное поле notes/],
  ];
  for (const [page, expected] of bad) assert.match(validate({pages: [page]}).join('\n'), expected);
});

test('input pictures are never overwritten and leftover pages are never deleted', async () => {
  const page = {type: 'number', section: 'Раздел', value: '5'};
  const clash = {pages: [{type: 'screenshot-card', section: 'Раздел', phrase: 'Фраза', card: {image: '01.png'}}]};
  await inTemp(clash, async file => {
    const picture = join(dirname(file), '01.png');
    writeFileSync(picture, 'source');
    await assert.rejects(renderCarousel(file), /была бы перезаписана/);
    assert.equal(readFileSync(picture, 'utf-8'), 'source');
  });
  await inTemp({pages: [page]}, async file => {
    const leftover = join(dirname(file), '02.png');
    writeFileSync(leftover, 'mine');
    const {warnings} = await renderCarousel(file);
    assert.equal(readFileSync(leftover, 'utf-8'), 'mine');
    assert.ok(warnings.some(w => w.includes('02.png')));
  });
});

test('a broken picture gives a readable error', async () => {
  const content = {pages: [{type: 'closing', section: 'Раздел', phrase: 'Вопрос?', photo: {src: 'broken.jpg'}}]};
  await inTemp(content, async (file, out) => {
    writeFileSync(join(dirname(file), 'broken.jpg'), 'not an image');
    await assert.rejects(renderCarousel(file, out), e => e instanceof ContentError && /не читается/.test(e.message));
  });
});

test('a long number shrinks to fit and pages come out 1080x1440', async () => {
  const content = {pages: [{type: 'number', section: 'Раздел', value: '14 072 100', caption: 'показов'}]};
  await inTemp(content, async (file, out) => {
    const result = await renderCarousel(file, out);
    assert.ok(result.pages[0].numberSize < 260, `number stayed at ${result.pages[0].numberSize}`);
    assert.deepEqual(size(join(out, '01.png')), [1080, 1440]);
    assert.ok(existsSync(join(out, 'contact.png')));
  });
});

test('vertical overflow fails and writes nothing', async () => {
  const fill = (length) => 'щщщщщщщщ '.repeat(20).slice(0, length).trim();
  const content = {pages: [{type: 'number', section: 'Раздел', value: '8', caption: fill(80), accent: fill(50), note: [fill(150)]}]};
  await inTemp(content, async (file, out) => {
    await assert.rejects(renderCarousel(file, out), e => e instanceof ContentError && /не помещается по высоте/.test(e.message));
    assert.ok(!existsSync(out) || readdirSync(out).length === 0);
  });
});

test('text over the face on a photo page is refused', async () => {
  const photo = fileURLToPath(new URL('./examples/cherny/photos/closing.jpg', import.meta.url));
  const content = {pages: [{type: 'closing', section: 'Раздел', phrase: 'Вопрос?', signName: 'Имя', photo: {src: photo, face: [0, 0, 1, 1]}}]};
  await inTemp(content, async (file, out) => {
    await assert.rejects(renderCarousel(file, out), /текст закрывает лицо/);
  });
});
