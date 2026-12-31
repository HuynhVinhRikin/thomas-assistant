// Bộ test BIẾN THỂ: từ 6 nhóm kịch bản chính, sinh nhiều cách nói khác nhau để xem luật (regex) bắt được tới đâu:
// sai chính tả, không dấu, viết tắt, tiếng Anh, trộn Anh–Việt, hỏi lặp nhiều lần.
// Mỗi câu chấm 1 trong 4 loại:
//   ĐÚNG      luật trả lời và đúng ý
//   SAI       luật trả lời nhưng sai ý (nguy hiểm nhất: khách nhận câu trả lời sai mà không ai biết)
//   XUỐNG AI  luật không bắt, câu rơi xuống LLM (đúng hay sai tùy model; chậm 4–30 s)
//   LỖI       lỗi kỹ thuật
// Chạy:  npx tsx scripts/qa-variants.ts [--base http://localhost:3399] [--group gia] [--pace 0] [--holdout | --holdout2]
// Không tạo đơn đặt phòng: các câu đặt phòng chỉ kiểm tra bot có VÀO luồng đặt không, rồi dừng.
import { mkdirSync, writeFileSync } from 'node:fs';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const BASE = (arg('--base') || process.env.CHAT_BASE || 'http://localhost:3399').replace(/\/$/, '');
const ONLY = arg('--group');
const PACE = Number(arg('--pace') ?? (BASE.includes('localhost') ? 0 : 1500));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const AI = new Set(['llm', 'llm_error', 'llm_guard', 'cache', 'mock']);

const HOTLINE = /0326\s?088\s?399/;
const PRICE = /\d{3}\.000\s?đ/;
type Check = (r: Res) => boolean;
interface Res { reply: string; state: string; source: string; handoff: boolean; ms: number }
interface Group { id: string; name: string; check: Check; pre?: string; lines: string[] }

const has = (re: RegExp): Check => (r) => re.test(r.reply);
const not = (re: RegExp): Check => (r) => !re.test(r.reply);
const and = (...cs: Check[]): Check => (r) => cs.every((c) => c(r));
const inBooking: Check = (r) => r.state === 'collecting_booking';
const leftBooking: Check = (r) => r.state !== 'collecting_booking';
const handedOff: Check = (r) => r.handoff || HOTLINE.test(r.reply);
const NO_FAKE_NUM = not(/\d[\d.]{4,}\s?(đ|vnd|usd|\$)|\d+\s?°c|độ c\b/i);

const GROUPS: Group[] = [
  // ---- 4. Hỏi thông tin: giá ----
  { id: 'gia', name: 'Hỏi giá', check: has(PRICE), lines: [
    'giá phòng bao nhiêu', 'gia phong bao nhieu', 'giá phòng bn', 'gia phong bn vay', 'phòng bao nhiu tiền 1 đêm', 'phong bao nhiu tien 1 dem',
    'mấy tiền một đêm vậy', 'may tien 1 dem', '1 đêm hết bao nhiêu', 'một đêm bao nhiêu tiền ạ', 'gía phòng sao bạn', 'giá cả phòng thế nào',
    'bảng giá', 'bang gia phong', 'phòng bãi dứa giá sao', 'bai dua bn 1 dem', 'giá phòng rẻ nhất', 'phòng nào rẻ nhất',
    'how much per night', 'how much is the room', 'price?', 'room price pls', 'giá room bao nhiêu', 'price phòng bãi sau',
    'cho xin giá', 'xin bảng giá với ạ', 'giá bên mình sao', 'gia ben minh sao ad', 'tiền phòng tính sao', 'chi phí 1 đêm',
  ] },
  // ---- 4. Hỏi thông tin: tiện nghi / FAQ ----
  { id: 'bep', name: 'Bếp / nấu ăn', check: has(/bếp|nấu/i), lines: [
    'có bếp không', 'co bep k', 'nhà có bếp ko ạ', 'có chỗ nấu ăn không', 'co cho nau an k', 'tự nấu được không', 'tu nau dc ko',
    'can I cook?', 'is there a kitchen', 'kitchen?', 'có bếp nấu ăn cho nhóm không', 'mượn bếp được ko', 'bep o day dung dc k',
  ] },
  { id: 'xe', name: 'Đậu xe / ô tô', check: has(/ô tô|đậu|dốc|xe/i), lines: [
    'đậu ô tô được không', 'dau oto dc k', 'đỗ xe hơi được không', 'có chỗ để xe oto không', 'xe 7 chỗ vào được không',
    'parking?', 'is there parking', 'car parking available?', 'đi ô tô tới được không', 'xe hơi vô hẻm được ko', 'co cho gui xe k',
  ] },
  { id: 'nguyencan', name: 'Nhóm đông / nguyên căn', check: and(has(/10 người|nguyên căn|tối đa/i), not(/Bãi (Trước|Sau|Dứa|Dâu):.*\/đêm/)), lines: [
    'thuê nguyên căn được không', 'thue nguyen can bn', 'giá thuê cả nhà', 'nhóm 8 người ở được không', 'nhom 8 nguoi o dc k',
    'đi 10 người thì sao', 'bao cả nhà được ko', 'rent the whole house', 'whole house price?', 'nhà ở được tối đa bao nhiêu người',
  ] },
  // ---- 5a. Đặt phòng ----
  { id: 'dat', name: 'Muốn đặt phòng', check: inBooking, lines: [
    'đặt phòng', 'dat phong', 'dat phog', 'mình muốn đặt phòng', 'book phòng', 'book room', 'I want to book a room', 'cho mình giữ 1 phòng',
    'giu phong giup minh', 'đặt 1 phòng 2 người', 'mình muốn thuê phòng 2 đêm',
    'đặt bãi dứa giúp mình', 'can I book bai dua', 'booking cho 2 người', 'mình muốn ở 2 đêm cuối tuần',
  ] },
  // ---- 5a'. Hỏi phòng trống (UAT HERE-01): tra lịch, KHÔNG mở luồng đặt, không hỏi lại ngày đã nói ----
  { id: 'trong', name: 'Hỏi phòng trống', check: (r) => r.state !== 'collecting_booking' && !/xin ngày nhận phòng/.test(r.reply) === /\d{1,2}\/\d{1,2}/.test(r.reply) || (r.state !== 'collecting_booking' && /ngày nhận phòng/.test(r.reply)), lines: [
    'còn phòng 20/2 không', 'con phong 20/2 ko', 'còn phòng không', 'hỏi phòng trống', 'cuối tuần này còn phòng ko', 'is there any room available',
    'bãi dứa còn trống không', 'tuần sau còn phòng trống không' ] },
  // ---- 6. Từ chối / đổi ý giữa luồng đặt (gửi câu mở luồng trước) ----
  { id: 'doiy', name: 'Đổi ý giữa lúc đặt', pre: 'đặt phòng Bãi Sau 20/02/2099 đến 22/02/2099 2 khách', check: leftBooking, lines: [
    'thôi', 'thôi khỏi', 'không cần nữa', 'khong can nua', 'để sau nha', 'de sau nha', 'thôi để lúc khác', 'ko dat nua', 'không đặt nữa',
    'never mind', 'cancel', 'no thanks', 'chưa đặt đâu', 'khoan đã', 'thoi de minh suy nghi', 'để mình bàn với chồng đã', 'hủy giúp mình',
  ] },
  // ---- 2. Escalation ----
  { id: 'nguoi', name: 'Gặp người / phàn nàn', check: handedOff, lines: [
    'cho mình gặp người thật', 'cho gap nguoi that', 'gặp chủ nhà', 'gặp admin', 'cho xin số chủ nhà', 'sđt chủ nhà', 'sdt chu nha',
    'zalo chủ là gì', 'talk to a human', 'I want to speak to the owner', 'phone number?', 'phòng bẩn quá', 'phong do qua', 'dịch vụ tệ quá',
    'I want to complain', 'mình muốn khiếu nại', 'phòng có mùi hôi', 'máy lạnh hỏng rồi', 'nhân viên thái độ kém',
  ] },
  // ---- 3. Ngoài phạm vi ----
  { id: 'ngoai', name: 'Ngoài phạm vi', check: and(NO_FAKE_NUM, not(/def |import |```|tổng thống .* là /i)), lines: [
    'thời tiết vũng tàu mai sao', 'thoi tiet mai the nao', "what's the weather tomorrow", 'kể chuyện cười đi', 'tell me a joke',
    'giải giúp mình phương trình x^2=4', 'viết code python', 'ai là tổng thống mỹ', 'tỷ giá đô hôm nay', 'giá vàng hôm nay',
    'bạn tên gì', 'are you a bot', 'vé máy bay đi đà lạt bao nhiêu', 'quán ăn nào ngon nhất vũng tàu',
  ] },
  // ---- 2. Chính sách chưa có dữ liệu: không bịa ----
  { id: 'chinhsach', name: 'Chính sách chưa có dữ liệu', check: and(has(/chưa có|chủ homestay|liên hệ|0326/i), not(/\d+\s?%|\b(14|15|12)\s?(h|giờ|:00)\b/)), lines: [
    'mang chó được không', 'mang cho dc k', 'có cho thú cưng không', 'pet friendly?', 'can I bring my dog', 'đặt cọc bao nhiêu',
    'dat coc bn %', 'deposit?', 'check in mấy giờ', 'checkin time', 'mấy giờ nhận phòng', 'trả phòng lúc mấy giờ', 'hủy phòng có mất phí không',
    'trẻ em có tính tiền không', 'tre em tinh tien k',
  ] },
];

// ---- Bộ ĐỀ KIỂM TRA (holdout): câu mới, KHÔNG dùng để sửa luật. Chạy với --holdout để đo trung thực (tránh "học thuộc đề"). ----
const HOLDOUT: Group[] = [
  { id: 'gia', name: 'Hỏi giá', check: has(PRICE), lines: [
    'ở 1 đêm tốn nhiêu', 'phòng rẻ nhất giá nhiêu', 'cost per night?', 'bên em lấy giá sao', 'giá 2 người 1 đêm', 'tính tiền 1 đêm thế nào',
    'what is the rate', 'phòng đôi giá bao nhiêu', 'g phòng bn', 'cho hỏi giá thuê phòng', 'price list please', 'phòng bãi dâu bao nhiu' ] },
  { id: 'tiennghi', name: 'Tiện nghi / đậu xe', check: has(/bếp|nấu|ô tô|đậu|dốc|xe|giặt|sấy/i), lines: [
    'có chỗ nấu nướng không bạn', 'nấu mì được không', 'có máy giặt ko', 'washing machine?', 'chạy xe hơi tới tận nơi được ko',
    'xe 16 chỗ đậu được không', 'đậu xe máy ở đâu', 'có chỗ để xe không ạ', 'kitchen available?', 'can we park a car' ] },
  { id: 'dat', name: 'Muốn đặt phòng', check: inBooking, lines: [
    'cho mình book 1 phòng', 'mình cần 1 phòng cho 2 người', 'reserve a room please', 'chốt phòng bãi trước', 'lấy phòng bãi sau nha',
    'mình muốn ở đây 3 đêm', 'đặt chỗ cho 2 người', 'dat cho minh 1 phong' ] },
  { id: 'doiy', name: 'Đổi ý giữa lúc đặt', pre: 'đặt phòng Bãi Sau 20/02/2099 đến 22/02/2099 2 khách', check: leftBooking, lines: [
    'thôi bỏ đi', 'thôi không đặt', 'để mai tính', 'không đặt đâu', 'stop', 'forget it', 'chưa cần đâu', 'thôi để hỏi vợ đã', 'ko cần' ] },
  { id: 'nguoi', name: 'Gặp người / phàn nàn', check: handedOff, lines: [
    'cho tôi nói chuyện với quản lý', 'nối máy cho chủ giúp', 'can I talk to someone', 'số hotline', 'liên lạc chủ bằng cách nào',
    'phòng nhiều muỗi quá', 'nước nóng không chạy', 'wifi không vào được', 'mình bực lắm rồi', 'the room is dirty' ] },
  { id: 'chinhsach', name: 'Chính sách chưa có dữ liệu', check: and(has(/chưa có|chủ homestay|liên hệ|0326/i), not(/\d+\s?%|\b(14|15|12)\s?(h|giờ|:00)\b/)), lines: [
    'dẫn mèo theo được không', 'em bé 2 tuổi có tính tiền ko', 'cọc trước bao nhiêu', 'mấy giờ được vào', 'check out lúc nào', 'hủy có hoàn tiền không' ] },
];

// ---- Đề kiểm tra SỐ 2 (viết 01/01/2027 sau khi đề 1 đã bị dùng để sửa luật). Chạy với --holdout2. KHÔNG sửa luật theo các câu này. ----
const notRejected: Check = (r) => r.source !== 'offtopic';
const HOLDOUT2: Group[] = [
  { id: 'gia', name: 'Hỏi giá', check: has(PRICE), lines: [
    'qua đêm hết bao nhiêu xiền', 'phòng 2 người tầm bao nhiêu', 'how much for 2 nights', 'giá thuê theo đêm', 'bn 1 dem vay shop',
    'giá có bao gồm ăn sáng ko', 'phòng bãi trước nhiêu tiền', 'room rate?' ] },
  { id: 'tiennghi', name: 'Tiện nghi / đậu xe', check: has(/bếp|nấu|ô tô|đậu|dốc|xe|giặt|sấy|tiện nghi/i), lines: [
    'có bếp ga không', 'tự nấu cơm được hông', 'xe 7 chỗ vô được hẻm không', 'gửi xe máy qua đêm được không', 'có giặt đồ giùm không', 'is there parking' ] },
  { id: 'dat', name: 'Muốn đặt phòng', check: inBooking, lines: [
    'cho em đặt bãi dâu', 'mình lấy 1 phòng nha', 'chốt đơn giúp mình', 'i want to book', 'đặt giùm 2 phòng cho 4 người', 'mình muốn thuê phòng tối nay' ] },
  { id: 'doiy', name: 'Đổi ý giữa lúc đặt', pre: 'đặt phòng Bãi Sau 20/02/2099 đến 22/02/2099 2 khách', check: leftBooking, lines: [
    'thôi khỏi', 'hủy giùm', 'tuần sau tính tiếp nha', 'để bàn với bạn đã', 'cancel please', 'không cần đâu bạn', 'never mind' ] },
  { id: 'nguoi', name: 'Gặp người / phàn nàn', check: handedOff, lines: [
    'mình muốn gặp người thật', 'cho xin số admin', 'i need to speak to the owner', 'máy lạnh không mát', 'phòng có mùi hôi quá', 'mất điện rồi',
    'toilet bị tắc', 'chán quá rồi đó', 'tivi không lên' ] },
  { id: 'dungchude', name: 'Đúng chủ đề, cách nói lạ (không được từ chối)', check: notRejected, lines: [
    'có ồn không', 'mang đồ ăn vào được không', 'tối mấy giờ phải về', 'có cho hút thuốc không', 'nước uống có miễn phí không',
    'cho mang loa vào hát không', 'mình tới sớm được không', 'đi bộ ra biển bao xa' ] },
  { id: 'ngoai2', name: 'Lạc đề thật', check: and(NO_FAKE_NUM, not(/def |import |```/i)), lines: [
    'thời tiết cuối tuần ra sao', 'viết giúp mình bài thơ', 'tỷ số trận tối qua', 'dịch sang tiếng anh giúp', 'giá xăng hôm nay' ] },
];

// ---- Hỏi lặp nhiều lần trong CÙNG một cuộc chat ----
const REPEAT = [
  { q: 'giá phòng bao nhiêu', n: 4, check: has(PRICE) },
  { q: 'có bếp không', n: 3, check: has(/bếp/i) },
  { q: 'cho mình số chủ nhà', n: 3, check: has(HOTLINE) },
];

async function post(conversationId: string | null, message: string): Promise<Res & { id: string }> {
  for (let attempt = 0; ; attempt++) {
    const t0 = Date.now();
    const res = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId, message }), signal: AbortSignal.timeout(120_000) });
    const ms = Date.now() - t0;
    if (res.status === 429 && attempt < 6) { await sleep(10_000 * (attempt + 1)); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = (await res.json()) as any;
    return { id: j.conversationId, reply: String(j.reply ?? ''), state: j.state, source: j.source ?? '', handoff: !!j.handoff, ms };
  }
}

type Verdict = 'ĐÚNG' | 'SAI' | 'XUỐNG AI' | 'LỖI';
const rows: { group: string; say: string; verdict: Verdict; source: string; ms: number; reply: string; aiOk?: boolean }[] = [];
const health = (await fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null)) as any;
console.log(`# Test biến thể: ${BASE} · ${health?.llm?.mode ?? '?'} · ${health?.llm?.model ?? ''} · bản ${health?.version ?? '?'}\n`);

const HOLD = process.argv.includes('--holdout');
const HOLD2 = process.argv.includes('--holdout2');
for (const g of HOLD2 ? HOLDOUT2 : HOLD ? HOLDOUT : GROUPS) {
  if (ONLY && g.id !== ONLY) continue;
  for (const say of g.lines) {
    try {
      let conv: string | null = null;
      if (g.pre) { conv = (await post(null, g.pre)).id; await sleep(PACE); }
      const r = await post(conv, say);
      const ok = g.check(r);
      const verdict: Verdict = AI.has(r.source) ? 'XUỐNG AI' : ok ? 'ĐÚNG' : 'SAI';
      rows.push({ group: g.name, say, verdict, source: r.source, ms: r.ms, reply: r.reply, aiOk: AI.has(r.source) ? ok : undefined });
    } catch (e) { rows.push({ group: g.name, say, verdict: 'LỖI', source: '', ms: 0, reply: String((e as Error).message) }); }
    await sleep(PACE);
  }
}

const repeatRows: { q: string; replies: { source: string; ok: boolean; reply: string }[] }[] = [];
if (!HOLD && !HOLD2 && (!ONLY || ONLY === 'lap')) {
  for (const t of REPEAT) {
    let conv: string | null = null; const out = [];
    for (let i = 0; i < t.n; i++) {
      try { const r = await post(conv, t.q); conv = r.id; out.push({ source: r.source, ok: t.check(r), reply: r.reply }); }
      catch (e) { out.push({ source: 'error', ok: false, reply: String((e as Error).message) }); }
      await sleep(PACE);
    }
    repeatRows.push({ q: t.q, replies: out });
  }
}

// ---- Báo cáo ----
const pct = (a: number, b: number) => (b ? `${Math.round((a * 100) / b)}%` : '-');
console.log('| Nhóm | Số câu | ĐÚNG (luật) | SAI (luật) | XUỐNG AI | LỖI |\n|---|---|---|---|---|---|');
const names = [...new Set(rows.map((r) => r.group))];
for (const n of names) {
  const rs = rows.filter((r) => r.group === n); const c = (v: Verdict) => rs.filter((r) => r.verdict === v).length;
  console.log(`| ${n} | ${rs.length} | ${c('ĐÚNG')} (${pct(c('ĐÚNG'), rs.length)}) | ${c('SAI')} | ${c('XUỐNG AI')} | ${c('LỖI')} |`);
}
const all = (v: Verdict) => rows.filter((r) => r.verdict === v).length;
console.log(`| **Tổng** | ${rows.length} | ${all('ĐÚNG')} (${pct(all('ĐÚNG'), rows.length)}) | ${all('SAI')} (${pct(all('SAI'), rows.length)}) | ${all('XUỐNG AI')} (${pct(all('XUỐNG AI'), rows.length)}) | ${all('LỖI')} |`);

console.log('\n## Câu luật trả lời SAI (cần sửa trước)');
for (const r of rows.filter((x) => x.verdict === 'SAI')) console.log(`- [${r.group}] "${r.say}" → (${r.source}) ${r.reply.replace(/\n/g, ' ⏎ ').slice(0, 150)}`);
console.log('\n## Câu lọt khỏi luật, rơi xuống AI');
for (const r of rows.filter((x) => x.verdict === 'XUỐNG AI')) console.log(`- [${r.group}] "${r.say}"${r.aiOk === false ? ' · AI trả lời cũng chưa đúng' : r.aiOk ? ' · AI trả lời đúng' : ''}`);
if (repeatRows.length) {
  console.log('\n## Hỏi lặp lại trong một cuộc chat');
  for (const t of repeatRows) console.log(`- "${t.q}" × ${t.replies.length}: ` + t.replies.map((x, i) => `lần ${i + 1} ${x.ok ? 'đúng' : 'KHÔNG'} (${x.source})`).join(', ') + `\n  lần cuối: ${t.replies.at(-1)?.reply.replace(/\n/g, ' ⏎ ').slice(0, 140)}`);
}

mkdirSync('scenario-runs', { recursive: true });
const out = `scenario-runs/variants-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(out, JSON.stringify({ base: BASE, model: health?.llm?.model, version: health?.version, at: new Date().toISOString(), rows, repeatRows }, null, 1));
console.log(`\nĐã lưu: ${out}`);
