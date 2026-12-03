'use strict';
// node --test tools/instagram/cards.test.js
const test = require('node:test');
const assert = require('node:assert');
const { toPost, scheduleChunks } = require('./cards');

const card = (name) => ({ name, html: '' });
const range = (n) => [...Array(n)].map((_, i) => card(`s${i}`));

test('하룻밤 결과는 표지 + 경기 카드 하나의 게시물로 만든다', () => {
  const out = toPost('kbl-2026-11-22', card('cover'), range(3));
  assert.deepStrictEqual(out.map((c) => c.name), ['kbl-2026-11-22-01', 'kbl-2026-11-22-02', 'kbl-2026-11-22-03', 'kbl-2026-11-22-04']);
  assert.strictEqual(out[0].name.endsWith('-01'), true, '표지가 첫 장');
});

test('경기가 많아도 표지 없는 두 번째 게시물(p2)을 만들지 않는다', () => {
  const out = toPost('nba-2026-12-02', card('cover'), range(20));
  assert.strictEqual(out.length, 10, '인스타 10장 한도');
  assert.ok(out.every((c) => c.name.startsWith('nba-2026-12-02-')), '게시물 하나의 이름만 쓴다');
});

test('일정은 한 장에 6경기씩 나눈다', () => {
  assert.strictEqual(scheduleChunks(range(5)).length, 1);
  assert.strictEqual(scheduleChunks(range(6)).length, 1);
  assert.deepStrictEqual(scheduleChunks(range(7)).map((p) => p.length), [6, 1]);
  assert.deepStrictEqual(scheduleChunks(range(11)).map((p) => p.length), [6, 5]);
});

test('일정 슬라이드는 표지를 빼고 9장까지만(총 10장)', () => {
  assert.strictEqual(scheduleChunks(range(60)).length, 9);
});
