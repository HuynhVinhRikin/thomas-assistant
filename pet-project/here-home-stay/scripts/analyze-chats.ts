// Phân tích ngầm các cuộc chat đã lưu: nhóm khách, nhóm câu hỏi, dấu hiệu khách chưa hài lòng.
// Chạy: npx tsx scripts/analyze-chats.ts [đường-dẫn.sqlite]   (chỉ đọc, không sửa dữ liệu; in báo cáo Markdown)
import { DatabaseSync } from 'node:sqlite';
import { normalize } from '../src/util.js';

const file = process.argv[2] || process.env.DATABASE_PATH || './data/homestay.sqlite';
const db = new DatabaseSync(file, { readOnly: true });
type Msg = { role: 'user' | 'assistant'; content: string; source: string | null; ms: number | null };
const convs = db.prepare('SELECT id, state, created_at FROM conversations ORDER BY created_at').all() as { id: string; state: string }[];
const cols = (db.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).map((c) => c.name); // DB cũ chưa có source/ms
const sel = `role, content, ${cols.includes('source') ? 'source' : 'NULL AS source'}, ${cols.includes('ms') ? 'ms' : 'NULL AS ms'}`;
const msgsOf = (id: string) => db.prepare(`SELECT ${sel} FROM messages WHERE conversation_id = ? ORDER BY id`).all(id) as Msg[];

const TOPICS: [string, RegExp][] = [
  ['Khiếu nại / đổi đơn', /(complain|khieu nai|phan nan|that vong|khong hai long|te qua|doi ngay|them ngay|doi phong|huy don|dat .{0,25}roi)/],
  ['Tra đơn đã đặt', /(tra cuu|kiem tra|xem lai) (don|booking)|ma don|\bhr\d{3,}/],
  ['Phòng trống / lịch', /(con phong|phong trong|trong khong|het phong|\d{1,2}\s*[\/-]\s*\d{1,2})/],
  ['Đặt phòng', /(dat phong|dat truoc|giu phong|\bbook|muon o|muon thue)/],
  ['Giá', /(\bgia\b|bao nhieu|chi phi|phu thu)/],
  ['Xem phòng / tiện nghi', /(xem .*phong|cac phong|loai phong|tien nghi|wifi|bep|dieu hoa|nha ve sinh|wc)/],
  ['Chính sách', /(huy phong|hoan coc|dat coc|tre em|thu cung|chinh sach|quy dinh)/],
  ['Địa chỉ / giờ / đường đi', /(dia chi|o dau|duong|check ?-?in|check ?-?out|gio nhan|gio tra|do xe|o to|gan bien)/],
  ['Gặp chủ / liên hệ', /(gap chu|lien he|hotline|zalo|nhan vien|so dien thoai)/],
  ['Chào / cảm ơn / ok', /^(xin chao|chao|hello|hi|hey|alo|cam on|ok|oke|da|vang|bye|tam biet)\b/],
];
const topicOf = (t: string) => { const n = normalize(t); return TOPICS.find(([, re]) => re.test(n))?.[0] ?? 'Khác'; };
const UNKNOWN = /chua co thong tin xac nhan|su co ky thuat|chua hieu y/;
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0) + '%';
const table = (rows: (string | number)[][], head: string[]) => ['| ' + head.join(' | ') + ' |', '|' + head.map(() => '---').join('|') + '|', ...rows.map((r) => '| ' + r.join(' | ') + ' |')].join('\n');

const topicCount = new Map<string, number>(), samples = new Map<string, string[]>();
const groups = new Map<string, number>(); const unhappy: { conv: string; why: string; text: string }[] = [];
let userMsgs = 0, withSrc = 0; const bySrc = new Map<string, { n: number; ms: number }>();
for (const c of convs) {
  const m = msgsOf(c.id); const users = m.filter((x) => x.role === 'user');
  if (!users.length) continue;
  const topics = users.map((u) => topicOf(u.content)); userMsgs += users.length;
  users.forEach((u, i) => { topicCount.set(topics[i], (topicCount.get(topics[i]) ?? 0) + 1); const s = samples.get(topics[i]) ?? []; if (s.length < 3 && !s.includes(u.content)) s.push(u.content); samples.set(topics[i], s); });
  // nhóm khách theo hành trình
  const has = (t: string) => topics.includes(t);
  const g = c.state === 'booking_requested' ? 'Đã gửi yêu cầu đặt phòng'
    : has('Khiếu nại / đổi đơn') || has('Tra đơn đã đặt') ? 'Khách cũ (đổi/tra/khiếu nại)'
    : has('Đặt phòng') || has('Phòng trống / lịch') ? 'Quan tâm đặt nhưng chưa gửi yêu cầu'
    : has('Giá') ? 'Chỉ hỏi giá'
    : topics.every((t) => t.startsWith('Chào') || t === 'Khác') ? 'Chỉ chào / chưa rõ nhu cầu' : 'Tìm hiểu phòng, chính sách';
  groups.set(g, (groups.get(g) ?? 0) + 1);
  // dấu hiệu chưa hài lòng
  const seen = new Map<string, number>();
  m.forEach((x, i) => {
    if (x.role === 'assistant') {
      if (x.source) { withSrc++; const b = bySrc.get(x.source) ?? { n: 0, ms: 0 }; b.n++; b.ms += x.ms ?? 0; bySrc.set(x.source, b); }
      if (x.source === 'llm_error' || x.source === 'llm_guard' || UNKNOWN.test(normalize(x.content))) unhappy.push({ conv: c.id.slice(0, 6), why: 'Bot không trả lời được', text: m[i - 1]?.content ?? '' });
    } else {
      const k = normalize(x.content); seen.set(k, (seen.get(k) ?? 0) + 1);
      if (seen.get(k) === 2) unhappy.push({ conv: c.id.slice(0, 6), why: 'Hỏi lại cùng một câu (có thể chưa được đáp)', text: x.content });
      if (topics[users.indexOf(x)] === 'Khiếu nại / đổi đơn') unhappy.push({ conv: c.id.slice(0, 6), why: 'Khiếu nại / đổi đơn', text: x.content });
    }
  });
  const last = m[m.length - 1];
  if (last?.role === 'assistant' && UNKNOWN.test(normalize(last.content))) unhappy.push({ conv: c.id.slice(0, 6), why: 'Cuộc chat kết thúc ngay sau câu bot không biết', text: users[users.length - 1].content });
}

const out: string[] = [`# Phân tích hội thoại (${file})`, `${convs.length} cuộc chat, ${userMsgs} tin của khách. ${userMsgs < 200 ? '**Mẫu còn nhỏ: coi là gợi ý, chưa phải kết luận.**' : ''}`];
out.push('\n## Nhóm khách theo hành trình', table([...groups].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, v, pct(v, convs.length)]), ['Nhóm', 'Số cuộc', 'Tỉ lệ']));
out.push('\n## Nhóm câu hỏi', table([...topicCount].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, v, pct(v, userMsgs), (samples.get(k) ?? []).map((s) => `"${s.slice(0, 40)}"`).join(', ')]), ['Chủ đề', 'Số tin', 'Tỉ lệ', 'Ví dụ']));
if (bySrc.size) out.push('\n## Tầng trả lời (chỉ các tin đã ghi nguồn)', table([...bySrc].map(([k, v]) => [k, v.n, Math.round(v.ms / v.n) + ' ms']), ['Tầng', 'Số tin', 'TB']));
const uniq = new Map(unhappy.map((u) => [u.why + '|' + u.text, u]));
out.push('\n## Dấu hiệu khách chưa hài lòng', uniq.size ? table([...uniq.values()].slice(0, 25).map((u) => [u.why, `"${u.text.slice(0, 60)}"`, u.conv]), ['Dấu hiệu', 'Câu khách', 'Cuộc chat']) : 'Chưa thấy.');
console.log(out.join('\n'));
