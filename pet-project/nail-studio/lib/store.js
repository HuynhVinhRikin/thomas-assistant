import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { nowVN, parseDate, toHHMM, toMin } from './text.js';
import { ACTIVE, checkSlot, freeStaff, servicesOf, staffById, total } from './booking.js';

/** Dòng chủ tiệm tự gõ trên Sheet (vd 5/1/2027, 9h) đưa về cùng một dạng. */
export function normalizeRow(r, today) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : parseDate(r.date, today);
  const start = toMin(r.time);
  if (!date || Number.isNaN(start)) return null;
  const end = Number.isNaN(toMin(r.end)) ? start + (Number(r.minutes) || 60) : toMin(r.end);
  return { ...r, date, time: toHHMM(start), end: toHHMM(end) };
}

/**
 * Lịch hẹn. Google Sheet (nếu cấu hình) là nơi chủ tiệm xem và sửa; file local là bản sao
 * để Google chậm hoặc mất mạng thì khách vẫn đặt được, dòng chưa đẩy được sẽ đẩy lại sau.
 */
export function createStore({ file, sheetUrl, sheetSecret, sheet = () => ({ url: sheetUrl, secret: sheetSecret }), fetchImpl = fetch, clock = () => new Date() }) {
  let rows = [];
  try { rows = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  let chain = Promise.resolve();
  const serial = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };
  const save = () => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file + '.tmp', JSON.stringify(rows, null, 1), { mode: 0o600 }); renameSync(file + '.tmp', file); };

  async function call(action, payload = {}) {
    const { url, secret } = sheet();
    const res = await fetchImpl(url, { method: 'POST', redirect: 'follow', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ secret, action, ...payload }), signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Sheet HTTP ${res.status}`);
    const j = await res.json();
    if (!j.ok) throw new Error(`Sheet: ${j.error}`);
    return j;
  }

  async function push(b) {
    const { pending, ...row } = b;
    await call('upsert', { row });
    delete b.pending;
  }

  async function refresh() {
    if (!sheet().url) return;
    try {
      for (const b of rows.filter((x) => x.pending)) await push(b);
      const today = nowVN(clock()).date;
      const remote = (await call('list')).rows.map((r) => normalizeRow(r, today)).filter(Boolean);
      rows = [...remote, ...rows.filter((x) => x.pending)];
      save();
    } catch (e) { console.warn('[sheet]', e.message); }
  }

  async function sync(b) {
    save();
    if (!sheet().url) return;
    try { await push(b); save(); } catch (e) { console.warn('[sheet]', e.message); }
  }

  return {
    list: () => rows,
    refresh: () => serial(refresh),
    /** Kiểm chỗ và ghi trong cùng một lượt để hai khách không giành một slot. */
    create: (shop, { services, date, time, name, phone, staff = 'any', source = 'chat', note = '' }) => serial(async () => {
      await refresh();
      const list = servicesOf(shop, services);
      const { price, minutes } = total(list);
      const now = nowVN(clock());
      const problem = checkSlot(shop, rows, date, time, minutes, now, staff);
      if (problem) return { ok: false, ...problem };
      // khách không chọn thì giao cho thợ đang ít lịch nhất trong ngày
      const load = (x) => rows.filter((r) => r.date === date && r.staff === x.name && ACTIVE(r)).length;
      const who = staffById(shop, staff) || freeStaff(shop, rows, date, time, time + minutes).sort((a, b) => load(a) - load(b))[0];
      const b = {
        id: 'M' + randomBytes(3).toString('hex').toUpperCase(), createdAt: now.stamp, date, time: toHHMM(time), end: toHHMM(time + minutes),
        services: list.map((s) => s.name).join(' + '), minutes, price, name, phone, status: 'Đã đặt', source, note, staff: who.name, pending: true,
      };
      rows.push(b);
      await sync(b);
      return { ok: true, booking: b };
    }),
    cancel: (id, phone) => serial(async () => {
      await refresh();
      const b = rows.find((x) => String(x.id).toUpperCase() === id.toUpperCase() && x.phone === phone);
      if (!b) return null;
      b.status = 'Đã hủy';
      b.pending = true;
      await sync(b);
      return b;
    }),
  };
}
