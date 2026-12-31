// Phân tích một cuộc chat đã lưu: kết cục cuối cùng + lỗi/bất ổn. Thuần quy tắc (không gọi AI, không tốn tiền, chạy lại bao nhiêu lần cũng được).
import type { Db } from './db.js';
import { normalize, type Clock } from './util.js';

export type Outcome = 'booked' | 'booking_abandoned' | 'unanswered' | 'complaint' | 'dissatisfied' | 'silent_after_answer' | 'thanked' | 'greeting_only' | 'ongoing';
export interface Issue { code: string; text: string; sample?: string }
export interface Analysis { outcome: Outcome; issues: Issue[]; note: string }
export interface AMsg { role: 'user' | 'assistant'; content: string; source: string | null; ms: number | null }

export const OUTCOME_LABEL: Record<Outcome, string> = {
  booked: 'Đã gửi yêu cầu đặt phòng',
  booking_abandoned: 'Bỏ dở lúc đặt phòng',
  unanswered: 'Bot không trả lời được rồi khách im',
  complaint: 'Khiếu nại / đổi đơn',
  dissatisfied: 'Khách có vẻ chưa hài lòng',
  silent_after_answer: 'Khách hỏi xong rồi im lặng',
  thanked: 'Khách cảm ơn / kết thúc ổn',
  greeting_only: 'Chỉ chào, chưa nêu nhu cầu',
  ongoing: 'Đang trò chuyện',
};

export const TOPICS: [string, RegExp][] = [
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
export const topicOf = (t: string) => { const n = normalize(t); return TOPICS.find(([, re]) => re.test(n))?.[0] ?? 'Khác'; };
export const UNKNOWN = /chua co thong tin xac nhan|su co ky thuat|chua hieu y/;
/** Bot thật sự "chịu thua": câu ngắn kiểu từ chối. Câu trả lời dài có nhắc "chưa có thông tin xác nhận" cho một phòng thì vẫn là đã trả lời. */
export const gaveUp = (content: string) => UNKNOWN.test(normalize(content)) && content.length < 220;
const WRONG = /(khong dung|sai roi|khong phai|chua tra loi|khong hieu|tra loi khong lien quan|tra loi sai|khong giup|bot ngu|may moc)/;
const THANKS = /^(cam on|thanks|thank|ok|oke|da ok|vang|da vang|tuyet|hay qua|duoc roi|bye|tam biet)\b/;
const SLOW_MS = 8000, ONGOING_MIN = 30;

export function analyze(m: AMsg[], state: string, updatedAt: string, now: Date): Analysis {
  const users = m.filter((x) => x.role === 'user');
  const issues: Issue[] = [];
  const add = (code: string, text: string, sample?: string) => { if (!issues.some((i) => i.code === code && i.sample === sample)) issues.push({ code, text, sample }); };
  const topics = users.map((u) => topicOf(u.content));
  const last = m[m.length - 1];
  const lastUser = users[users.length - 1];

  const seen = new Map<string, number>();
  m.forEach((x, i) => {
    if (x.role === 'user') {
      const k = normalize(x.content); seen.set(k, (seen.get(k) ?? 0) + 1);
      if (seen.get(k) === 2) add('repeat_question', 'Khách hỏi lại cùng một câu: có thể câu trả lời chưa đúng ý', x.content);
      if (WRONG.test(k)) add('says_wrong', 'Khách nói bot trả lời sai / không hiểu', x.content);
      return;
    }
    const q = m[i - 1]?.content ?? '';
    if (x.source === 'llm_error') add('llm_error', 'AI bị lỗi khi trả lời', q);
    else if (x.source === 'llm_guard') add('llm_guard', 'Câu trả lời của AI bị chặn bởi bộ lọc', q);
    else if (gaveUp(x.content)) add('unknown', 'Bot không có thông tin để trả lời', q);
    if ((x.ms ?? 0) > SLOW_MS) add('slow', `Trả lời chậm (${Math.round((x.ms ?? 0) / 1000)} giây)`, q);
    const prev = m.slice(0, i).reverse().find((y) => y.role === 'assistant');
    if (prev && prev.content === x.content && x.content.length > 20) add('dup_reply', 'Bot trả lời y hệt câu trước', q);
  });

  const idleMin = (now.getTime() - new Date(updatedAt).getTime()) / 60_000;
  const lastBotBad = last?.role === 'assistant' && (last.source === 'llm_error' || last.source === 'llm_guard' || gaveUp(last.content));
  const hasComplaint = topics.includes('Khiếu nại / đổi đơn');
  const hasWrong = issues.some((i) => i.code === 'says_wrong' || i.code === 'repeat_question');

  let outcome: Outcome; let note: string;
  if (state === 'booking_requested') { outcome = 'booked'; note = 'Khách đã để lại thông tin đặt phòng.'; }
  else if (hasComplaint) { outcome = 'complaint'; note = 'Khách nhắc đến đổi đơn / khiếu nại: chủ nhà nên xem lại.'; }
  else if (idleMin < ONGOING_MIN) { outcome = 'ongoing'; note = 'Mới nhắn gần đây, chưa kết luận.'; }
  else if (state === 'collecting_booking') { outcome = 'booking_abandoned'; note = 'Khách đang điền thông tin đặt phòng thì dừng. Nên nhắn lại.'; }
  else if (lastBotBad) { outcome = 'unanswered'; note = 'Câu cuối bot không trả lời được rồi khách bỏ đi. Nên bổ sung FAQ/kịch bản.'; }
  else if (hasWrong) { outcome = 'dissatisfied'; note = 'Khách hỏi lại hoặc than trả lời không đúng ý.'; }
  else if (users.length && topics.every((t) => t.startsWith('Chào') || t === 'Khác') && users.every((u) => THANKS.test(normalize(u.content)) || topicOf(u.content).startsWith('Chào'))) { outcome = 'greeting_only'; note = 'Khách chỉ chào, không hỏi gì thêm.'; }
  else if (lastUser && THANKS.test(normalize(lastUser.content))) { outcome = 'thanked'; note = 'Khách kết thúc bằng lời cảm ơn / ok.'; }
  else { outcome = 'silent_after_answer'; note = `Bot đã trả lời câu "${(lastUser?.content ?? '').slice(0, 40)}" rồi khách không nhắn nữa.`; }
  return { outcome, issues, note };
}

export interface StoredAnalysis extends Analysis { analyzedAt: string }

/** Phân tích và lưu vào DB. all=true: làm lại tất cả; false: chỉ cuộc chưa phân tích hoặc có tin mới sau lần phân tích trước. */
export function analyzeAll(db: Db, clock: Clock, all: boolean): { analyzed: number; total: number } {
  const rows = db.prepare('SELECT id, state, updated_at, analyzed_at, outcome FROM conversations').all() as { id: string; state: string; updated_at: string; analyzed_at: string | null; outcome: string | null }[];
  const getMsgs = db.prepare('SELECT role, content, source, ms FROM messages WHERE conversation_id = ? ORDER BY id');
  const put = db.prepare('UPDATE conversations SET outcome = ?, outcome_note = ?, issues = ?, analyzed_at = ? WHERE id = ?');
  const now = clock.now(); let n = 0;
  for (const c of rows) {
    // cuộc đang chat phải tính lại khi hết 30 phút nên không bỏ qua
    if (!all && c.analyzed_at && c.analyzed_at >= c.updated_at && c.outcome && c.outcome !== 'ongoing') continue;
    const a = analyze(getMsgs.all(c.id) as unknown as AMsg[], c.state, c.updated_at, now);
    put.run(a.outcome, a.note, JSON.stringify(a.issues), now.toISOString(), c.id); n++;
  }
  return { analyzed: n, total: rows.length };
}
