
/**
 * Ghép system prompt theo thứ tự "cố định trước, thay đổi sau".
 * Ollama dùng lại phần đầu prompt giống hệt lần trước (không đọc lại), nên mọi thứ đổi theo từng câu hỏi
 * (đoạn liên quan, ngày hôm nay, bước đặt phòng) phải nằm CUỐI. Phần cố định = lời dặn gốc + hướng dẫn của chủ nhà + thông tin chung.
 */
export const DEFAULT_PERSONA = 'Bạn là trợ lý tư vấn của homestay. Xưng "em", gọi khách là "anh/chị". Giọng thân thiện, lễ phép, bằng tiếng Việt. Trả lời ngắn gọn, tối đa 3 câu, đúng ý khách vừa hỏi, không lặp lại câu trước.';

/**
 * Phần prompt của doanh nghiệp (chủ nhà nhập ở admin): giọng điệu, xưng hô + dặn thêm + dữ liệu.
 * Lõi quy tắc (là AI, không bịa, không xác nhận phòng/tiền...) KHÔNG nằm ở đây: Platform hoặc llm.ts ghép vào đầu.
 */
export function composeSystem(p: { persona?: string; notes?: string; core: string; related?: string[]; draftNote?: string; dateNote?: string }): string {
  const persona = p.persona?.trim() || DEFAULT_PERSONA;
  const stable = `${persona}${p.notes?.trim() ? `\n\n=== DẶN THÊM CỦA CHỦ NHÀ ===\n${p.notes.trim()}` : ''}\n\n=== THÔNG TIN DOANH NGHIỆP ===\n${p.core}`;
  const related = p.related?.length ? `\n\nThông tin liên quan tới câu hỏi:\n${p.related.map((x) => '- ' + x.replace(/\n+/g, ' ')).join('\n')}` : '';
  return `${stable}${related}${p.draftNote ?? ''}${p.dateNote ?? ''}`;
}
