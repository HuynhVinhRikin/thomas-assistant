import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { makeCtx, say, startServer, PASSWORD } from './helpers.js';
import { dumpKnowledge, homestayDocs, kbStatus, fuseHits, hybridRetrieve, localRetrieve, retrieve, scrub } from '../src/kb.js';
import { buildContext, getHomestay, saveHomestay } from '../src/knowledge.js';
import { composeSystem } from '../src/prompt.js';

// Dùng đúng code platform (lib/knowledge.js) để gói và vector đúng định dạng thật; chỉ thay model vector hóa bằng túi từ.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-kb-'));
const platform: any = await import('../../../lib/knowledge.js');
const DIM = 128;
const strip = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
const bow = async (texts: string[]) => texts.map((t) => {
  const v = new Array(DIM).fill(0);
  for (const w of strip(t).split(/[^a-z0-9]+/).filter((x) => x.length > 1)) v[crypto.createHash('md5').update(w).digest()[0] % DIM] += 1;
  return v;
});

function platformFetch(opts: { key?: { id: string; name: string }; sent?: string[]; down?: boolean } = {}): typeof fetch {
  const key = opts.key ?? { id: 'chuA', name: 'chuA' };
  return (async (url: any, init: any) => {
    if (opts.down) throw new Error('mạng đứt');
    const u = String(url), body = init.body ? JSON.parse(init.body) : {};
    const out = (status: number, b: any) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    try {
      if (u.endsWith('/knowledge/quota')) return out(200, { quota: platform.quotaOf(key.id) });
      if (u.endsWith('/knowledge/dump')) return out(200, await platform.dump(key, body.documents, { embed: bow }));
      if (u.endsWith('/knowledge/query-vector')) { opts.sent?.push(body.text); return out(200, await platform.queryVector(key, body, { embed: bow })); }
    } catch (e: any) { return out(e.status ?? 500, { error: { code: e.code, message: e.message, ...e.extra } }); }
    return out(404, {});
  }) as typeof fetch;
}

const LIVE = { LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'x', LLM_API_KEY: 'k', LLM_BASE_URL: 'http://platform.test/v1' };
function make(f?: typeof fetch) {
  const systems: string[] = [];
  const llm = { async generate(system: string) { systems.push(system); return { text: 'Dạ AI ạ.', inputTokens: 1, outputTokens: 1 }; } };
  return { ctx: makeCtx(LIVE, llm as any, f), systems };
}
const ASK = 'nếu mình hủy trước 3 ngày thì có được hoàn cọc lại không bạn nhỉ';

test('KB-C1 dump: lưu gói nhận từ platform, báo hạn mức còn lại', async () => {
  const { ctx } = make();
  assert.equal(kbStatus(ctx.db).ready, false);
  const r: any = await dumpKnowledge(ctx.cfg, ctx.db, homestayDocs(getHomestay(ctx.db)), platformFetch());
  assert.equal(r.ready, true); assert.ok(r.chunks >= 5); assert.equal(r.dim, DIM); assert.equal(r.quota.limit, 10);
  assert.equal(kbStatus(ctx.db).ready, true);
});

test('KB-C2 hỏi AI: chỉ đưa đoạn liên quan (ngắn hơn ngữ cảnh đầy đủ), đúng đoạn về hoàn cọc', async () => {
  const f = platformFetch();
  const { ctx, systems } = make(f);
  const full = composeSystem({ core: buildContext(getHomestay(ctx.db)) });
  await say(ctx, null, ASK);                                     // chưa có gói: tìm từ khóa tại máy
  const local = systems.at(-1)!;
  assert.match(local, /Thông tin liên quan/); assert.match(local, /hoàn cọc/);
  assert.ok(local.length < full.length, `ngắn hơn (tại máy): ${local.length} < ${full.length}`);
  await dumpKnowledge(ctx.cfg, ctx.db, homestayDocs(getHomestay(ctx.db)), f);
  const r: any = await say(ctx, null, ASK);
  assert.equal(r.source, 'llm');
  const slim = systems.at(-1)!;
  assert.match(slim, /Thông tin liên quan/); assert.match(slim, /hoàn cọc/);
  assert.ok(slim.length < full.length, `ngắn hơn (vector): ${slim.length} < ${full.length}`);
  assert.match(slim, /Tên: /); assert.match(slim, /Hotline/);     // phần cốt lõi luôn có
});

test('KB-C3 platform lỗi/chậm thì tìm từ khóa tại máy, chat vẫn trả lời', async () => {
  const { ctx, systems } = make(platformFetch());
  await dumpKnowledge(ctx.cfg, ctx.db, homestayDocs(getHomestay(ctx.db)), platformFetch());
  const down = makeCtx(LIVE, { async generate(s: string) { systems.push(s); return { text: 'Dạ AI ạ.', inputTokens: 1, outputTokens: 1 }; } } as any, platformFetch({ down: true }));
  down.db.exec('DELETE FROM kv WHERE key = \'kb\'');
  down.db.prepare('INSERT INTO kv(key, value) VALUES(?, ?)').run('kb', (ctx.db.prepare("SELECT value FROM kv WHERE key = 'kb'").get() as any).value);
  const r: any = await say(down, null, ASK);
  assert.equal(r.source, 'llm');
  assert.match(systems.at(-1)!, /Thông tin liên quan/); assert.match(systems.at(-1)!, /hoàn cọc/);
});

test('KB-C8 tìm từ khóa tại máy: đúng đoạn, câu lạ thì không trả gì (chat dùng ngữ cảnh đầy đủ)', () => {
  const { ctx } = make(platformFetch());
  const h = getHomestay(ctx.db);
  const hits = localRetrieve(h, ASK, 4);
  assert.ok(hits.length > 0 && hits.length <= 4);
  assert.match(hits.map((x) => x.text).join('\n'), /hoàn cọc|hủy/i);
  assert.deepEqual(localRetrieve(h, 'zzzz qqqq', 4), []);
});

test('KB-C9 system prompt: phần cố định đứng trước, phần đổi theo câu hỏi nằm cuối (để Ollama dùng lại phần đã đọc)', () => {
  const core = 'Tên: Homestay A\nĐịa chỉ: X';
  const a = composeSystem({ notes: 'Xưng em.', core, related: ['Giá phòng 500k'], dateNote: '\n\nNgày hôm nay: 2026-12-31' });
  const b = composeSystem({ notes: 'Xưng em.', core, related: ['Cho mang thú cưng'], draftNote: '\nĐang đặt phòng', dateNote: '\n\nNgày hôm nay: 2027-01-05' });
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  const shared = a.slice(0, i);
  assert.ok(shared.includes('Địa chỉ: X') && shared.includes('Xưng em.'), 'phần chung phải gồm lời dặn gốc, hướng dẫn chủ nhà, thông tin chung');
  assert.ok(shared.length > 0.6 * a.length * 0.8, `phần chung quá ngắn: ${shared.length}/${a.length}`);
  assert.ok(!shared.includes('Giá phòng') && !shared.includes('Ngày hôm nay'));
});

test('KB-C4 câu hỏi gửi lên platform đã bỏ số điện thoại và email', async () => {
  const sent: string[] = [];
  const f = platformFetch({ sent });
  const { ctx } = make(f);
  await dumpKnowledge(ctx.cfg, ctx.db, homestayDocs(getHomestay(ctx.db)), f);
  await retrieve(ctx.cfg, ctx.db, 'mình là An, sđt 0912 345 678, mail an@gmail.com, hủy trước 3 ngày có hoàn cọc không', 4, f);
  assert.equal(sent.length, 1); assert.doesNotMatch(sent[0], /\d{5}|@/); assert.match(sent[0], /hoàn cọc/);
  assert.equal(scrub('a'.repeat(500)).length, 300);
});

test('KB-C5 hết hạn mức dump: báo lỗi 429 giữ câu "liên hệ admin", gói cũ vẫn dùng được', async () => {
  const key = { id: 'chuHet', name: 'chuHet' };
  const f = platformFetch({ key });
  const { ctx } = make(f);
  platform.setQuota(key.id, 1);
  await dumpKnowledge(ctx.cfg, ctx.db, homestayDocs(getHomestay(ctx.db)), f);
  await assert.rejects(() => dumpKnowledge(ctx.cfg, ctx.db, homestayDocs(getHomestay(ctx.db)), f), (e: any) => e.status === 429 && /liên hệ admin/i.test(e.message));
  assert.equal(kbStatus(ctx.db).ready, true);
  assert.ok((await retrieve(ctx.cfg, ctx.db, 'hủy phòng hoàn cọc', 3, f))!.length > 0);
});

test('KB-C6 API admin: xem trạng thái + bấm cập nhật = một lần dump', async () => {
  const { ctx } = make(platformFetch({ key: { id: 'chuApi', name: 'chuApi' } }));
  const { base, close } = await startServer(ctx);
  try {
    const login = await fetch(base + '/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const get = async (m: string, p: string) => { const r = await fetch(base + p, { method: m, headers: { cookie } }); return { status: r.status, json: await r.json() as any }; };
    assert.equal((await fetch(base + '/api/admin/kb')).status, 401);
    const before = (await get('GET', '/api/admin/kb')).json;
    assert.equal(before.ready, false); assert.equal(before.platform, true); assert.equal(before.quota.remaining, 10);
    assert.ok(before.docs.length >= 3 && before.docs.every((x: any) => x.chars > 0), 'xem trước các mục sẽ gửi đi');
    const d = await get('POST', '/api/admin/kb/dump');
    assert.equal(d.status, 200); assert.equal(d.json.ready, true); assert.equal(d.json.quota.remaining, 9);
    const after = (await get('GET', '/api/admin/kb')).json;
    assert.equal(after.ready, true); assert.equal(after.quota.remaining, 9);
  } finally { close(); }
});

test('KB-C7 admin xem được nội dung gửi đi + đoạn đã nạp; sửa dữ liệu thì báo cần cập nhật lại', async () => {
  const { ctx } = make(platformFetch({ key: { id: 'chuView', name: 'chuView' } }));
  const { base, close } = await startServer(ctx);
  try {
    const login = await fetch(base + '/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const get = async (m: string, p: string) => (await (await fetch(base + p, { method: m, headers: { cookie } })).json()) as any;
    const before = await get('GET', '/api/admin/kb');
    assert.ok(before.docs.every((d: any) => d.text && d.text.length === d.chars), 'xem được toàn văn từng mục sẽ gửi');
    assert.deepEqual(before.items, []); assert.equal(before.stale, null);
    await get('POST', '/api/admin/kb/dump');
    const after = await get('GET', '/api/admin/kb');
    assert.equal(after.items.length, after.chunks); assert.ok(after.items.every((c: any) => c.text && !('v' in c)), 'có nội dung, không lộ vector');
    assert.equal(after.stale, false);
    const h = getHomestay(ctx.db); h.policies.cancellation = 'Chính sách hủy mới: không hoàn cọc.';
    saveHomestay(ctx.db, h);
    assert.equal((await get('GET', '/api/admin/kb')).stale, true);
    await get('POST', '/api/admin/kb/dump');
    const again = await get('GET', '/api/admin/kb');
    assert.equal(again.stale, false);
    assert.ok(again.items.some((c: any) => /không hoàn cọc/.test(c.text)), 'cập nhật xong thì đoạn đã nạp có nội dung mới');
  } finally { close(); }
});

test('KB-C10 tìm kết hợp: đoạn được cả vector lẫn từ khóa chọn lên đầu, trùng thì gộp; vector hỏng vẫn còn từ khóa', async () => {
  const A = { text: 'Hủy trước 3 ngày được hoàn cọc 100%.', score: 0.5, doc: 'policy' }, B = { text: 'Phòng Bãi Dứa có bồn tắm.', score: 0.4, doc: 'rooms' }, C = { text: 'Giờ nhận phòng 14:00.', score: 0.3, doc: 'info' };
  const f = fuseHits([[A, B], [C, { ...A, text: 'Chính sách: Hủy trước 3 ngày được hoàn cọc 100%.' }]], 3);
  assert.equal(f.length, 3);
  assert.match(f[0].text, /hoàn cọc/);                       // A có mặt ở cả hai danh sách
  assert.equal(f.filter((x) => /hoàn cọc/.test(x.text)).length, 1); // gộp, không lặp
  const f2 = f0();
  function f0() { return fuseHits([[], [A, B]], 4).map((x) => x.text); }
  assert.deepEqual(f2, [A.text, B.text]);
  const { ctx } = make(platformFetch());
  const h = getHomestay(ctx.db);
  const down = await hybridRetrieve(ctx.cfg, ctx.db, h, ASK, 4, platformFetch({ down: true }));
  assert.ok(down.length > 0 && /hoàn cọc|hủy/i.test(down.map((x) => x.text).join(' ')));
  await dumpKnowledge(ctx.cfg, ctx.db, homestayDocs(h), platformFetch());
  const both = await hybridRetrieve(ctx.cfg, ctx.db, h, ASK, 4, platformFetch());
  assert.ok(both.length > 0 && both.length <= 4 && /hoàn cọc|hủy/i.test(both[0].text));
});
