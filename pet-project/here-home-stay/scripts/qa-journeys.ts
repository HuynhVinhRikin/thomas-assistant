// Kịch bản DÀI: mỗi kịch bản là MỘT cuộc chat 10–16 lượt như khách thật đi đặt phòng (hỏi lan man, đổi ý, gõ sai,
// hỏi chen giữa lúc đặt, chốt đơn rồi hủy). In toàn bộ hội thoại để người đọc chấm, kèm cờ cảnh báo tự động.
// Chạy: npx tsx scripts/qa-journeys.ts [--base https://herevt-chat.v-servia.id.vn] [--only J1] [--pace 1200]
// Lưu ý: J1 và J3 tạo đơn thật (tên "Test Hanh Trinh", SĐT 0912345679) rồi tự hủy ở cuối cùng cuộc chat.
import { mkdirSync, writeFileSync } from 'node:fs';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const BASE = (arg('--base') || 'http://localhost:3399').replace(/\/$/, '');
const ONLY = arg('--only');
const PACE = Number(arg('--pace') ?? (BASE.includes('localhost') ? 0 : 1200));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PHONE = '0912345679';

type Say = string | ((prev: string) => string);
interface Journey { id: string; who: string; turns: Say[] }

const bookingId = (prev: string) => prev.match(/\b(BK-[A-Z0-9]+|HR\d+)\b/)?.[1] ?? '';
const JOURNEYS: Journey[] = [
  { id: 'J1', who: 'Cặp đôi đi cuối tuần, hỏi kỹ rồi chốt, sau đó hủy', turns: [
    'chào shop', 'bên mình có phòng nào nhìn ra biển không', 'phòng đó cuối tuần giá sao', 'có bếp để nấu ăn không',
    'ok vậy cho mình đặt bãi dứa nha', '13/2', '15/2', 'tổng hết bao nhiêu vậy', '2 người', 'cọc trước bao nhiêu',
    'đồng ý', 'Test Hanh Trinh', '091234567', PHONE, 'đơn của mình xác nhận chưa', 'thôi mình muốn hủy đơn vừa đặt', PHONE,
    'đồng ý' ] },
  { id: 'J2', who: 'Nhóm bạn 6 người, gõ không dấu, hỏi nguyên căn, đổi ngày rồi bỏ ngang', turns: [
    'hi ad', 'nhom minh 6 nguoi co o dc ko', 'thue nguyen can gia bn', 'xe 7 cho dau dc ko', 'co cho nuong bbq ko',
    'ok dat phong cho nhom minh', '20/3 den 22/3', 'a nham, 27/3 den 29/3 nha', '6 nguoi', 'dc roi nhung de minh hoi ban da', 'bye' ] },
  { id: 'J3', who: 'Khách nước ngoài, nói tiếng Anh trộn tiếng Việt, đặt nhanh', turns: [
    'hello', 'how much per night', 'is there any room available 6/3 to 8/3', 'i want to book bai sau', '2 guests', 'yes', 'Test Hanh Trinh',
    PHONE, 'thank you', 'actually please cancel my booking', PHONE, 'yes' ] },
  { id: 'J4', who: 'Khách khó tính: chê đắt, trả giá, hỏi lan man giữa lúc đặt, cuối cùng không đồng ý để lại SĐT', turns: [
    'giá phòng bao nhiêu', 'sao mắc vậy', 'bớt chút được không em', 'phòng nào rẻ nhất', 'thôi đặt phòng rẻ nhất cho mình',
    'ngày mai', 'ở 1 đêm thôi', '2 khách', 'chủ home là ai vậy', 'wifi mạnh không', 'không đồng ý đâu', 'ok bye' ] },
  { id: 'J5', who: 'Khách đang ở gặp sự cố, bực, đòi gặp quản lý, rồi hỏi đổi ngày đơn', turns: [
    'em ơi wifi phòng không vào được', 'máy lạnh cũng không mát luôn', 'mình bực lắm rồi đó', 'cho mình nói chuyện với quản lý',
    'số chủ nhà là gì', 'mình muốn đổi ngày đơn đã đặt', PHONE, 'ok cảm ơn' ] },
];

async function post(conversationId: string | null, message: string) {
  for (let attempt = 0; ; attempt++) {
    const t0 = Date.now();
    const res = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId, message }), signal: AbortSignal.timeout(120_000) });
    const ms = Date.now() - t0;
    if (res.status === 429 && attempt < 6) { await sleep(10_000 * (attempt + 1)); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = (await res.json()) as any;
    return { id: j.conversationId as string, reply: String(j.reply ?? ''), state: String(j.state ?? ''), source: String(j.source ?? ''), cards: j.cards?.items?.length ?? 0, handoff: !!j.handoff, ms };
  }
}

// Cờ tự động (chỉ để gợi ý chỗ cần đọc kỹ; chấm cuối cùng là người đọc)
function flags(say: string, r: Awaited<ReturnType<typeof post>>, prevReplies: string[]): string[] {
  const f: string[] = [];
  if (r.source === 'offtopic') f.push('bị coi là lạc đề');
  if (/llm_error|llm_guard/.test(r.source)) f.push('AI lỗi/bị chặn');
  if (r.ms > 8000) f.push(`chậm ${Math.round(r.ms / 1000)}s`);
  if (prevReplies.includes(r.reply)) f.push('lặp nguyên câu trước');
  if (/SỐ MẪU|bản DEMO|chưa có thông tin xác nhận/i.test(r.reply)) f.push('lộ ghi chú nội bộ');
  if (/\b(tôi|bạn)\b/.test(r.reply) && r.source.startsWith('llm')) f.push('xưng tôi/bạn');
  return f;
}

const out: any[] = [];
let md = `# Kịch bản dài nhiều lượt: ${BASE}\n`;
const health = (await fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null)) as any;
md += `Bản ${health?.version ?? '?'} · ${health?.llm?.mode ?? '?'} · ${health?.llm?.model ?? ''}\n`;
console.log(md);
for (const j of JOURNEYS) {
  if (ONLY && j.id !== ONLY) continue;
  let conv: string | null = null, prev = '';
  const prevReplies: string[] = [];
  const log: any[] = [];
  const head = `\n## ${j.id}. ${j.who}\n`;
  md += head; console.log(head);
  for (const t of j.turns) {
    const say = typeof t === 'function' ? t(prev) : t;
    try {
      const r = await post(conv, say);
      conv = r.id; prev = r.reply;
      const fl = flags(say, r, prevReplies); prevReplies.push(r.reply);
      const line = `**Khách:** ${say}\n**Bot** (${r.source}, ${r.ms}ms, ${r.state}${r.cards ? `, ${r.cards} thẻ phòng` : ''}${r.handoff ? ', chuyển chủ nhà' : ''})${fl.length ? ` ⚠ ${fl.join('; ')}` : ''}:\n${r.reply}\n`;
      md += line + '\n'; console.log(line);
      log.push({ say, ...r, flags: fl });
    } catch (e: any) {
      const line = `**Khách:** ${say}\n**LỖI:** ${e.message}\n`; md += line; console.log(line); log.push({ say, error: e.message });
    }
    await sleep(PACE);
  }
  out.push({ id: j.id, who: j.who, conversationId: conv, turns: log });
}
mkdirSync('scenario-runs', { recursive: true });
const ts = new Date().toISOString().replace(/[:.]/g, '-');
writeFileSync(`scenario-runs/journeys-${ts}.json`, JSON.stringify(out, null, 2));
writeFileSync(`scenario-runs/journeys-${ts}.md`, md);
console.log(`\nĐã lưu: scenario-runs/journeys-${ts}.md`);
