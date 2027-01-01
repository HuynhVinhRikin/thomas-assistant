import { normalize } from './util.js';

/**
 * Phân loại câu khách nhắn bằng quy tắc (regex + vài phép kiểm tra ký tự), KHÔNG dùng thư viện, KHÔNG gọi AI.
 * Chạy vài micro-giây. Chỉ câu không thuộc loại nào mới đi tiếp sang AI.
 */
export type SmallTalk = 'greeting' | 'thanks' | 'bye' | 'ack';

// Rút gọn kéo dài chữ ("hellooo", "hiii", "okkk", "camonnn") rồi bỏ dấu câu/emoji
function squash(text: string): string {
  const n = normalize(text).replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  return n.replace(/(\p{L})\1{2,}/gu, '$1'); // "helloooo" -> "hello", "okkk" -> "ok" (3 chữ giống nhau trở lên thì gộp)
}
const ADDR = '(?: (?:ban|shop|ad|admin|anh|chi|em|e|homestay|chu nha|bot|oi|a|ah|nhe|nha|ạ))*';
const GREETING = new RegExp(`^(?:xin chao|chao|hel+o+|hallo+|hi+|hey+|alo|a lo|good (?:morning|afternoon|evening)|chao buoi (?:sang|trua|chieu|toi)|co ai (?:o day |do )?khong|shop oi|ad oi|admin oi|ban oi|oi)${ADDR}$`);
const THANKS = new RegExp(`^(?:cam on|camon|cam ơn|thanks|thank you|thank|thankyou|thx|tks|tk|cam on nhieu|cam on rat nhieu|cam on nha|ok cam on|da cam on)${ADDR}(?: nhieu| nhe| nha| a| ah)*$`);
const BYE = new RegExp(`^(?:bye|bye bye|goodbye|tam biet|hen gap lai|chao tam biet|ok bye|thoi nhe|thoi nha|chao nhe|minh di day|em di day)${ADDR}$`);
const ACK = new RegExp(`^(?:ok+|oke+|okay|okie+|o k|da|vang|vâng|u|uh|uhm|um|ừ|duoc|duoc roi|ok roi|oke roi|roi|hieu roi|da hieu|ok nhe|ok nha|da vang|da roi|a|ah|a ra vay|the a|vay a|vay ha|hay|tot|tuyet|ok tot|ok em|ok ban|da ok|da oke|haha|hihi|hehe|ha ha|hi hi)${ADDR}$`);

// "không cần đâu bạn": khách từ chối lời mời, không hỏi gì. Bỏ dấu thì "đâu" thành "dau" giống "đậu (xe)", trước bị trả lời chỗ đậu ô tô
// "Không" trơn khi không có câu hỏi nào đang chờ (luồng đặt phòng tự xử lý "không" của nó trước khi tới đây)
const DECLINE = new RegExp(`^(?:(?:khong|ko|k|hong) can(?: dau)?|khong|ko|hong|khong a|thoi khong)${ADDR}$`);
export function classifySmallTalk(text: string): SmallTalk | null {
  const n = squash(text);
  if (!n) return /[:;=]-?[)dp]|[\u{1F44D}\u{1F64F}\u{1F60A}\u{1F600}\u{1F642}\u{2764}]/u.test(text) ? 'ack' : null; // mặt cười, 👍, 🙏
  if (n.length > 40) return null;
  if (n.length <= 1 && text.replace(/\s/g, '').length >= 3) return null; // "aaaa" bị rút còn "a": không phải lời đáp
  if (THANKS.test(n)) return 'thanks';
  if (GREETING.test(n)) return 'greeting';
  if (BYE.test(n)) return 'bye';
  if (ACK.test(n) || DECLINE.test(n)) return 'ack';
  return null;
}

const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|xyz|top|vip|cc|ru|cn|bet|club|site|online|shop|info|me|ly)\b|bit\.ly|t\.me\/)/i;
const VOWELS = /[aeiouy]/;

/** Lý do tin nhắn là rác/vô nghĩa, hoặc null nếu có vẻ là câu thật. */
export function spamReason(text: string, recentUser: string[] = []): string | null {
  const raw = text.trim();
  if (!raw) return 'empty';
  if (URL_RE.test(raw)) return 'link';
  const letters = normalize(raw).replace(/[^a-z0-9]/g, '');
  if (letters.length === 0) return 'no_text';                       // chỉ emoji/dấu câu: "???", "😀😀"
  const compact = raw.replace(/\s/g, '');
  if (!/^[\d+().-]+$/.test(compact) && (/(.)\1{5,}/.test(compact) || /^(.)\1{2,}$/.test(compact))) return 'repeat_char'; // "aaaaaaa", "hhhhhhhh", "aaa"
  if (letters.length <= 1) return 'too_short';                      // "a", "k", "5"
  // gõ bậy trên bàn phím: toàn từ ≥5 chữ không có nguyên âm ("asdfgh", "qwrtp"), hoặc ≥ 7 chữ vô nghĩa lặp mẫu
  const words = normalize(raw).split(/[^a-z0-9]+/).filter(Boolean);
  const alpha = words.filter((w) => /^[a-z]+$/.test(w));
  if (alpha.length && alpha.length === words.length && alpha.every((w) => w.length >= 5 && !VOWELS.test(w))) return 'keyboard_mash';
  if (words.length === 1 && /^[a-z]{8,}$/.test(words[0]) && /(asd|sdf|dfg|fgh|ghj|hjk|jkl|qwe|wer|ert|rty|tyu|yui|uio|iop|zxc|xcv|cvb|vbn|bnm)/.test(words[0])) return 'keyboard_mash';
  // lặp y hệt tin ngay trước đó ≥ 3 lần
  const key = normalize(raw);
  const same = recentUser.slice(-3).filter((m) => normalize(m) === key).length;
  if (same >= 3) return 'flood';
  return null;
}

export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
