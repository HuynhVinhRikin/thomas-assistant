import { SYSTEM_PROMPT } from './llm.js';

/**
 * Ghép system prompt theo thứ tự "cố định trước, thay đổi sau".
 * Ollama dùng lại phần đầu prompt giống hệt lần trước (không đọc lại), nên mọi thứ đổi theo từng câu hỏi
 * (đoạn liên quan, ngày hôm nay, bước đặt phòng) phải nằm CUỐI. Phần cố định = lời dặn gốc + hướng dẫn của chủ nhà + thông tin chung.
 */
export function composeSystem(p: { notes?: string; core: string; related?: string[]; draftNote?: string; dateNote?: string }): string {
  const stable = `${SYSTEM_PROMPT}${p.notes?.trim() ? `\n\n=== HƯỚNG DẪN THÊM CỦA CHỦ NHÀ ===\n${p.notes.trim()}` : ''}\n\n=== BUSINESS CONTEXT ===\n${p.core}`;
  const related = p.related?.length ? `\n\nThông tin liên quan tới câu hỏi:\n${p.related.map((x) => '- ' + x.replace(/\n+/g, ' ')).join('\n')}` : '';
  return `${stable}${related}${p.draftNote ?? ''}${p.dateNote ?? ''}`;
}
