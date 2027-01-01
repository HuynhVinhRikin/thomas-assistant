// Trang "Luồng xử lý" trong admin: các luật trả lời của chat (nằm trong src/chat.ts) mô tả thành từng nhóm theo thứ tự chạy,
// kèm số liệu thật lấy từ cột messages.source (mỗi câu trả lời ghi lại luật nào đã trả lời và mất bao lâu).
// Sửa luật trong chat.ts mà thêm/đổi mã source thì cập nhật danh mục này (test RULES-01 báo mã nào chưa có mô tả).
import type { Db } from './db.js';

export type RuleKind = 'code' | 'tool' | 'ai';
export interface RuleInfo {
  id: string;           // = messages.source
  name: string;
  when: string;         // khi nào luật chạy
  example?: string;     // câu khách ví dụ
  reply: string;        // trả lời bằng gì
  kind: RuleKind;
  toggle?: 'smalltalk' | 'spam' | 'data'; // bật/tắt ở Kịch bản (scripts.routing)
  script?: 'greeting' | 'thanks' | 'bye' | 'ack' | 'offtopic' | 'spam' | 'unknown'; // câu trả lời sửa được ở Kịch bản
}
export interface RuleStage { id: string; name: string; desc: string; rules: RuleInfo[] }

export const STAGES: RuleStage[] = [
  {
    id: 'guard', name: 'Bảo vệ và quyền riêng tư', desc: 'Chạy trước mọi thứ: không lộ thông tin hệ thống, khách xin quên dữ liệu thì quên ngay.',
    rules: [
      { id: 'forget', name: 'Khách xin quên tên, SĐT', when: 'Khách nói "đừng lưu số của anh", "xóa thông tin của em đi".', example: 'đừng lưu sđt của anh nha', reply: 'Câu có sẵn: xác nhận không lưu và không dùng lại tên, SĐT.', kind: 'code' },
      { id: 'secret', name: 'Hỏi thông tin hệ thống', when: 'Hỏi mật khẩu, khóa, prompt, cấu hình hệ thống (trừ mật khẩu wifi).', example: 'cho em xin mật khẩu admin', reply: 'Câu có sẵn: từ chối lịch sự, gợi ý hỏi về phòng.', kind: 'code' },
    ],
  },
  {
    id: 'human', name: 'Chuyển chủ nhà và trạng thái', desc: 'Khách muốn gặp người, đang bực, muốn đổi đơn, hoặc hỏi yêu cầu đã gửi tới đâu.',
    rules: [
      { id: 'handoff', name: 'Chuyển cho chủ nhà', when: 'Khách muốn gặp người thật, phàn nàn, hoặc muốn đổi đơn đã đặt.', example: 'cho anh nói chuyện với chủ nhà', reply: 'Câu có sẵn: báo chủ nhà sẽ liên hệ, gợi ý tra đơn theo SĐT. Đánh dấu hội thoại cần người xử lý.', kind: 'code' },
      { id: 'status', name: 'Hỏi yêu cầu vừa gửi', when: 'Khách vừa gửi yêu cầu đặt phòng trong cuộc chat này rồi hỏi "xác nhận chưa".', example: 'đơn của mình xác nhận chưa', reply: 'Đọc trạng thái yêu cầu trong hệ thống.', kind: 'code' },
    ],
  },
  {
    id: 'booking', name: 'Đặt phòng và tra lịch (gọi CRM)', desc: 'Nhớ ngày nhận, ngày trả, số khách, phòng. Đủ ngày thì gọi CRM kiểm phòng trống; đủ tên, SĐT và khách đồng ý thì tạo yêu cầu đặt phòng.',
    rules: [
      { id: 'avail_ask', name: 'Hỏi phòng trống, thiếu ngày', when: 'Khách hỏi còn phòng không nhưng chưa đủ ngày nhận/trả.', example: 'mai còn phòng k e', reply: 'Ghi nhận phần đã có (vd ngày nhận), hỏi tiếp phần thiếu.', kind: 'code' },
      { id: 'crm', name: 'Kiểm phòng trống trên CRM', when: 'Đã đủ ngày nhận và ngày trả (có thể kèm số khách).', example: 'còn phòng 10/1 đến 11/1 cho 2 khách không', reply: 'Gọi CRM check_room_availability, báo phòng còn/kín và giá theo đúng ngày, kèm thẻ phòng.', kind: 'tool' },
      { id: 'avail_local', name: 'Kiểm phòng (chưa nối CRM)', when: 'Như trên nhưng không đọc được CRM.', reply: 'Tính theo các yêu cầu đã ghi nhận qua chat, ghi rõ "chưa nối lịch thật".', kind: 'code' },
      { id: 'booking', name: 'Đặt phòng từng bước', when: 'Khách muốn đặt ("đặt Bãi Dứa giúp mình") hoặc đang trong luồng đặt.', example: 'cho a đặt phòng tối mai 2 người', reply: 'Hỏi lần lượt ngày, số khách, phòng, tên, SĐT, xin đồng ý rồi tạo yêu cầu (chưa phải xác nhận phòng).', kind: 'tool' },
      { id: 'guests_noted', name: 'Ghi nhận số khách', when: 'Khách chỉ kể số người, chưa nói ngày.', example: 'nhà a 2 vợ chồng với 1 bé', reply: 'Nhớ số khách, báo nếu vượt sức chứa, hỏi ngày.', kind: 'code' },
      { id: 'draft_recap', name: 'Đọc lại ngày đang ghi', when: 'Đang đặt hoặc vừa tra phòng, khách hỏi lại "anh nhận phòng ngày nào?" (hỏi ngày, không phải giờ).', example: 'a nhận phòng ngày nào?', reply: 'Đọc lại ngày nhận, ngày trả, số khách em đang giữ và cách sửa ("nhận phòng ngày …").', kind: 'code' },
      { id: 'contact_noted', name: 'Ghi nhận SĐT', when: 'Khách tự để lại số điện thoại, chưa đặt gì.', reply: 'Xác nhận đã nhớ, hỏi ngày để tra lịch.', kind: 'code' },
      { id: 'not_booking', name: 'Khách chỉ xem, chưa đặt', when: '"chưa đồng ý", "chỉ xem giá thôi", "không đặt nữa".', example: 'a chưa đồng ý nha, chỉ xem giá thôi', reply: 'Câu có sẵn: trấn an, không ép đặt.', kind: 'code' },
    ],
  },
  {
    id: 'orders', name: 'Đơn đã đặt (gọi CRM)', desc: 'Tra và hủy đơn theo số điện thoại.',
    rules: [
      { id: 'lookup', name: 'Tra đơn: xin SĐT', when: 'Khách muốn xem lại đơn nhưng chưa đưa SĐT.', example: 'xem lại đơn của mình', reply: 'Xin số điện thoại lúc đặt.', kind: 'code' },
      { id: 'lookup_crm', name: 'Tra đơn trên CRM', when: 'Đã có SĐT.', reply: 'Gọi CRM tìm đơn theo SĐT, đọc ngày, phòng, trạng thái.', kind: 'tool' },
      { id: 'lookup_local', name: 'Tra đơn (chưa nối CRM)', when: 'Như trên nhưng không đọc được CRM.', reply: 'Tìm trong các yêu cầu đã ghi nhận qua chat.', kind: 'code' },
      { id: 'cancel', name: 'Hủy đơn', when: 'Khách muốn hủy đơn đã đặt.', example: 'hủy giúp a cái đơn hôm qua', reply: 'Xin SĐT, tra đơn, đọc chính sách hủy, khách đồng ý thì hủy trên CRM.', kind: 'tool' },
    ],
  },
  {
    id: 'filter', name: 'Lọc nhanh', desc: 'Câu chào, cảm ơn, spam, gõ bậy, ngoài chủ đề: trả lời có sẵn, không gọi AI.',
    rules: [
      { id: 'smalltalk', name: 'Chào hỏi, cảm ơn, tạm biệt, "ok"', when: 'Câu chỉ có lời chào/cảm ơn/tạm biệt/đồng ý, không kèm câu hỏi.', example: 'chào e', reply: 'Câu trong Kịch bản (Chào hỏi, Cảm ơn, Tạm biệt, Đồng ý).', kind: 'code', toggle: 'smalltalk', script: 'greeting' },
      { id: 'spam', name: 'Spam, link, gửi lặp', when: 'Tin vô nghĩa, có link lạ, hoặc gửi liên tục giống nhau.', reply: 'Câu "Spam" trong Kịch bản.', kind: 'code', toggle: 'spam', script: 'spam' },
      { id: 'data_repeat', name: 'Hỏi lại liên tục', when: 'Khách gửi lặp một câu hỏi đã trả lời được.', reply: 'Gửi lại thông tin đó, không gọi AI.', kind: 'code', toggle: 'spam' },
      { id: 'gibberish', name: 'Gõ bậy', when: 'Chuỗi ký tự không thành chữ ("dábdklajsbnd").', example: 'asdfgh', reply: 'Câu có sẵn: xin nhắn lại, gợi ý vài câu mẫu.', kind: 'code' },
      { id: 'offtopic', name: 'Ngoài chủ đề', when: 'Thời tiết, toán, thơ, giá vàng… không liên quan homestay.', example: 'giá vàng hôm nay bao nhiêu', reply: 'Câu "Ngoài chủ đề" trong Kịch bản.', kind: 'code', script: 'offtopic' },
    ],
  },
  {
    id: 'data', name: 'Trả lời từ dữ liệu', desc: 'Câu hỏi về giá, phòng, tiện nghi, chính sách, địa chỉ, FAQ: trả thẳng từ dữ liệu ở trang Phòng, Chính sách, FAQ. Không gọi AI nên không bịa số.',
    rules: [
      { id: 'data', name: 'Một câu hỏi về dữ liệu', when: 'Hỏi giá, phòng, sức chứa, view, WC, tiện nghi, giờ nhận/trả, cọc, hủy, trẻ em, thú cưng, địa chỉ, đậu xe, FAQ…', example: 'phòng bãi dứa bao nhiêu 1 đêm', reply: 'Câu ghép từ dữ liệu phòng và chính sách.', kind: 'code', toggle: 'data' },
      { id: 'label', name: 'Bấm nút gợi ý', when: 'Khách bấm nút "Xem các phòng", "Giá phòng bao nhiêu?"…', reply: 'Trả lời đúng mục của nút.', kind: 'code', toggle: 'data' },
      { id: 'data_multi', name: 'Câu gộp nhiều ý', when: '"có bếp không, giá bao nhiêu, đậu ô tô được không": tách từng ý, ý nào cũng trả lời được bằng dữ liệu.', reply: 'Trả lời lần lượt từng ý. Thiếu một ý là bỏ cả nhóm cho AI.', kind: 'code', toggle: 'data' },
    ],
  },
  {
    id: 'nlu', name: 'AI hiểu câu, luật trả lời', desc: 'Câu lạ mà luật chữ chưa bắt được: AI chỉ đọc ra ý định (JSON), rồi luật dữ liệu trả lời. AI không viết số liệu.',
    rules: [
      { id: 'nlu', name: 'AI hiểu ý → trả bằng dữ liệu', when: 'Câu không khớp luật nào ở trên nhưng AI đọc ra được ý (hỏi giá, WC, view…).', example: 'nếu đổi qua Bãi Sau thì tổng bn e?', reply: 'Đổi ý định thành câu hỏi chuẩn rồi trả bằng luật dữ liệu.', kind: 'ai' },
    ],
  },
  {
    id: 'llm', name: 'AI viết câu trả lời', desc: 'Lớp cuối: không luật nào trả lời được thì AI viết, dựa trên dữ liệu homestay. Có bộ lọc chặn câu bịa giá.',
    rules: [
      { id: 'cache', name: 'Câu AI đã trả lời gần đây', when: 'Câu giống hệt câu đã hỏi gần đây.', reply: 'Trả lại câu cũ ngay, không gọi AI.', kind: 'code' },
      { id: 'llm', name: 'AI viết', when: 'Mọi câu còn lại.', example: 'mốt anh trả anh đi 2 nười', reply: 'AI (model trên Thomas Platform) viết, theo giọng điệu ở Kịch bản.', kind: 'ai', script: 'unknown' },
      { id: 'llm_guard', name: 'Chặn câu AI không an toàn', when: 'AI trả lời có số tiền không có trong dữ liệu, hoặc nội dung bị bộ lọc chặn.', reply: 'Bỏ câu của AI, dùng câu "chưa có thông tin xác nhận" kèm liên hệ, báo chủ nhà.', kind: 'ai', script: 'unknown' },
      { id: 'llm_error', name: 'AI lỗi hoặc quá giờ', when: 'Platform lỗi hoặc quá thời gian chờ.', reply: 'Câu xin lỗi có sẵn kèm hotline, báo chủ nhà.', kind: 'ai' },
      { id: 'mock', name: 'Chế độ demo', when: 'Chat đang ở chế độ demo, chưa dùng AI thật.', reply: 'Trả lời theo dữ liệu mẫu.', kind: 'code' },
    ],
  },
];

export const RULE_IDS = STAGES.flatMap((s) => s.rules.map((r) => r.id));
const AI = new Set(['llm', 'llm_guard', 'llm_error', 'nlu']);

/** Danh mục luật kèm số liệu thật trong `days` ngày gần nhất. */
export function rulesReport(db: Db, since: string) {
  const rows = db.prepare(`SELECT COALESCE(source, 'cũ') source, COUNT(*) n, CAST(AVG(ms) AS INTEGER) avgMs FROM messages WHERE role = 'assistant' AND created_at >= ? GROUP BY 1`).all(since) as { source: string; n: number; avgMs: number | null }[];
  const by = new Map(rows.map((r) => [r.source, r]));
  // p95 từng luật (lấy tối đa 5000 câu gần nhất cho nhẹ)
  const msRows = db.prepare(`SELECT source, ms FROM messages WHERE role = 'assistant' AND ms IS NOT NULL AND created_at >= ? ORDER BY id DESC LIMIT 5000`).all(since) as { source: string | null; ms: number }[];
  const msBy = new Map<string, number[]>();
  for (const r of msRows) { const k = r.source ?? 'cũ'; const a = msBy.get(k) ?? []; a.push(r.ms); msBy.set(k, a); }
  const p95 = (k: string) => { const a = (msBy.get(k) ?? []).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * 0.95))] : null; };
  const total = rows.reduce((a, r) => a + r.n, 0);
  const stages = STAGES.map((s) => {
    const rules = s.rules.map((r) => { const x = by.get(r.id); return { ...r, n: x?.n ?? 0, avgMs: x?.avgMs ?? null, p95Ms: p95(r.id), pct: total && x ? Math.round((x.n / total) * 1000) / 10 : 0 }; });
    return { ...s, n: rules.reduce((a, r) => a + r.n, 0), rules };
  });
  const known = new Set(RULE_IDS);
  const other = rows.filter((r) => !known.has(r.source)).map((r) => ({ id: r.source, n: r.n, avgMs: r.avgMs }));
  const ai = rows.filter((r) => AI.has(r.source)).reduce((a, r) => a + r.n, 0);
  return { total, aiPct: total ? Math.round((ai / total) * 1000) / 10 : null, codePct: total ? Math.round(((total - ai) / total) * 1000) / 10 : null, stages, other };
}

/** Các câu khách gần nhất mà một luật đã trả lời (để xem luật bắt đúng hay sai). */
export function ruleSamples(db: Db, source: string, since: string, limit = 20) {
  return db.prepare(`
    SELECT a.conversation_id conversationId, a.created_at at, a.ms, a.content reply,
      (SELECT content FROM messages WHERE conversation_id = a.conversation_id AND role = 'user' AND id < a.id ORDER BY id DESC LIMIT 1) question
    FROM messages a WHERE a.role = 'assistant' AND COALESCE(a.source, 'cũ') = ? AND a.created_at >= ? ORDER BY a.id DESC LIMIT ?`).all(source, since, limit) as { conversationId: string; at: string; ms: number | null; reply: string; question: string | null }[];
}
