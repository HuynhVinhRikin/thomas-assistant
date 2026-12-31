import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fillerDelay, FILLER_DEFAULT_MS, FILLER_DEFAULT_TEXT } from '../src/chat.js';
import { makeCtx, startServer } from './helpers.js';

const Q = 'Nhà mình có chỗ nào ngắm hoàng hôn đẹp không, mình đi cặp đôi muốn lãng mạn một chút';
const slowCtx = (waitMs: number) => makeCtx({}, { async generate(_s, _m, onDelta) { await new Promise((r) => setTimeout(r, waitMs)); const t = 'Dạ có sân thượng ạ.'; onDelta?.(t); return { text: t, inputTokens: 1, outputTokens: 1 }; } });

async function events(base: string, body: object) {
  const r = await fetch(base + '/api/chat?stream=1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await r.text()).split('\n\n').filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, '')));
}

test('FILL-01 thời gian chờ: payload > Platform > mặc định 5 giây', () => {
  assert.equal(FILLER_DEFAULT_MS, 5000);
  assert.equal(fillerDelay({ message: 'x' }, null), 5000);
  assert.equal(fillerDelay({ message: 'x' }, { fillerAfterMs: 3000 }), 3000);
  assert.equal(fillerDelay({ message: 'x', fillerAfterMs: 1200 }, { fillerAfterMs: 3000 }), 1200);
  assert.equal(fillerDelay({ message: 'x', fillerAfterMs: 0 }, { fillerAfterMs: 3000 }), 0);
  assert.equal(fillerDelay({ message: 'x', fillerAfterMs: 99_999 }, null), 30_000);
});

test('FILL-02 AI chậm hơn thời gian chờ: gửi câu đệm trước chữ đầu tiên, không lưu vào lịch sử', async () => {
  const srv = await startServer(slowCtx(500));
  try {
    const ev = await events(srv.base, { message: Q, fillerAfterMs: 100 });
    const iF = ev.findIndex((e) => e.filler), iD = ev.findIndex((e) => e.delta);
    assert.ok(iF >= 0 && iF < iD, JSON.stringify(ev));
    assert.equal(ev[iF].filler, FILLER_DEFAULT_TEXT);
    assert.equal(ev.filter((e) => e.filler).length, 1);
    const done = ev.find((e) => e.done);
    const hist = await (await fetch(srv.base + '/api/chat/' + done.conversationId)).json();
    assert.ok(!hist.messages.some((m: any) => m.content === FILLER_DEFAULT_TEXT));
  } finally { await srv.close(); }
});

test('FILL-03 AI trả kịp hoặc khách tắt (0): không có câu đệm', async () => {
  const srv = await startServer(slowCtx(300));
  try {
    assert.ok(!(await events(srv.base, { message: Q, fillerAfterMs: 2000 })).some((e) => e.filler));
    assert.ok(!(await events(srv.base, { message: Q + ' nhé', fillerAfterMs: 0 })).some((e) => e.filler));
  } finally { await srv.close(); }
});

test('FILL-04 payload fillerAfterMs sai kiểu bị từ chối 400', async () => {
  const srv = await startServer(slowCtx(0));
  try {
    const r = await fetch(srv.base + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'hi', fillerAfterMs: -5 }) });
    assert.equal(r.status, 400);
  } finally { await srv.close(); }
});
