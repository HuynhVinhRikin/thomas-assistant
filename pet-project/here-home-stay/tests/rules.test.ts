import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PASSWORD, makeCtx, startServer } from './helpers.js';
import { RULE_IDS, STAGES } from '../src/rules.js';

const J = { 'content-type': 'application/json' };
async function login(base: string) {
  const r = await fetch(base + '/api/admin/login', { method: 'POST', headers: J, body: JSON.stringify({ password: PASSWORD }) });
  return r.headers.get('set-cookie')!.split(';')[0];
}

test('RULES-01 mọi mã source trong chat.ts đều có mô tả ở trang Luồng xử lý, không trùng mã', () => {
  const src = readFileSync(new URL('../src/chat.ts', import.meta.url), 'utf8');
  const used = new Set([...src.matchAll(/source = '([a-z_]+)'/g)].map((m) => m[1]));
  for (const m of src.matchAll(/source = \w+\.source === 'crm' \? '([a-z_]+)' : '([a-z_]+)'/g)) { used.add(m[1]); used.add(m[2]); }
  const missing = [...used].filter((x) => !RULE_IDS.includes(x));
  assert.deepEqual(missing, [], 'mã chưa có mô tả trong src/rules.ts: ' + missing.join(', '));
  assert.equal(new Set(RULE_IDS).size, RULE_IDS.length, 'mã bị trùng');
  for (const s of STAGES) for (const r of s.rules) assert.ok(r.name && r.when && r.reply, r.id);
});

test('RULES-02 số liệu theo luật lấy từ hội thoại thật, câu mẫu của từng luật; cần đăng nhập', async () => {
  const ctx = makeCtx();
  const s = await startServer(ctx);
  try {
    assert.equal((await fetch(s.base + '/api/admin/rules')).status, 401);
    for (const m of ['chào em', 'Giá phòng Mây?', 'chào em']) await fetch(s.base + '/api/chat', { method: 'POST', headers: J, body: JSON.stringify({ message: m }) });
    const cookie = await login(s.base);
    const r = await (await fetch(s.base + '/api/admin/rules?days=1', { headers: { cookie } })).json();
    assert.equal(r.total, 3);
    const rule = (id: string) => r.stages.flatMap((x: any) => x.rules).find((x: any) => x.id === id);
    assert.equal(rule('smalltalk').n, 2);
    assert.equal(rule('smalltalk').pct, 66.7);
    assert.equal(rule('data').n + rule('label').n, 1);
    assert.equal(r.routing.smalltalk, true);
    const sm = await (await fetch(s.base + '/api/admin/rules/smalltalk/samples?days=1', { headers: { cookie } })).json();
    assert.equal(sm.samples.length, 2);
    assert.equal(sm.samples[0].question, 'chào em');
  } finally { s.close(); }
});

test('RULES-03 thử một câu: ra đúng luật, không để lại cuộc chat, không tính lượt dùng', async () => {
  const ctx = makeCtx();
  const s = await startServer(ctx);
  try {
    const cookie = await login(s.base);
    const convs = () => (ctx.db.prepare('SELECT COUNT(*) n FROM conversations').get() as { n: number }).n;
    const used = () => (ctx.db.prepare('SELECT COALESCE(SUM(chats), 0) n FROM usage').get() as { n: number }).n;
    const before = [convs(), used()];
    const r = await (await fetch(s.base + '/api/admin/rules/test', { method: 'POST', headers: { ...J, cookie }, body: JSON.stringify({ message: 'chào em' }) })).json();
    assert.equal(r.source, 'smalltalk');
    assert.ok(r.reply.length > 0);
    assert.deepEqual([convs(), used()], before);
    assert.equal((await fetch(s.base + '/api/admin/rules/test', { method: 'POST', headers: { ...J, cookie }, body: '{}' })).status, 400);
  } finally { s.close(); }
});
