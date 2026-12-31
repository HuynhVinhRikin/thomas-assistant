import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, analyzeAll, type AMsg } from '../src/analysis.js';
import { makeCtx, say } from './helpers.js';

const u = (content: string): AMsg => ({ role: 'user', content, source: null, ms: null });
const a = (content: string, source = 'data', ms = 5): AMsg => ({ role: 'assistant', content, source, ms });
const now = new Date('2026-06-01T05:00:00Z');
const old = '2026-06-01T01:00:00Z';

test('khách hỏi xong im lặng', () => {
  assert.equal(analyze([u('Giá phòng bao nhiêu?'), a('Từ 500k/đêm')], 'chatting', old, now).outcome, 'silent_after_answer');
});
test('bot không biết rồi khách bỏ đi', () => {
  const r = analyze([u('Có cho nuôi rắn không?'), a('Mình chưa có thông tin xác nhận về việc này', 'llm')], 'chatting', old, now);
  assert.equal(r.outcome, 'unanswered');
  assert.ok(r.issues.some((i) => i.code === 'unknown'));
});
test('bỏ dở đặt phòng, đã đặt, đang chat, khách hỏi lại', () => {
  assert.equal(analyze([u('đặt phòng'), a('Tên anh/chị?')], 'collecting_booking', old, now).outcome, 'booking_abandoned');
  assert.equal(analyze([u('đặt phòng'), a('Đã nhận')], 'booking_requested', old, now).outcome, 'booked');
  assert.equal(analyze([u('giá?'), a('500k')], 'chatting', '2026-06-01T04:50:00Z', now).outcome, 'ongoing');
  const r = analyze([u('wifi có không'), a('Dạ có wifi miễn phí ở tất cả các phòng ạ'), u('wifi có không'), a('Dạ có wifi miễn phí ở tất cả các phòng ạ')], 'chatting', old, now);
  assert.equal(r.outcome, 'dissatisfied');
  assert.ok(r.issues.some((i) => i.code === 'repeat_question') && r.issues.some((i) => i.code === 'dup_reply'));
});
test('lưu vào DB và chạy lại được', async () => {
  const ctx = makeCtx();
  await say(ctx, null, 'Giá phòng bao nhiêu?');
  ctx.clock = { now: () => new Date('2026-06-01T09:00:00Z') };
  assert.equal(analyzeAll(ctx.db, ctx.clock, false).analyzed, 1);
  assert.equal(analyzeAll(ctx.db, ctx.clock, false).analyzed, 0);
  assert.equal(analyzeAll(ctx.db, ctx.clock, true).analyzed, 1);
  const row = ctx.db.prepare('SELECT outcome FROM conversations').get() as { outcome: string };
  assert.equal(row.outcome, 'silent_after_answer');
});
