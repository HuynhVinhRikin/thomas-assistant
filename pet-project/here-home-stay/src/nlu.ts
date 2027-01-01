// Cách B: AI chỉ HIỂU câu khách (ý định + chi tiết), không viết câu trả lời.
// AI trả về một dòng JSON ngắn → code đổi thành các câu hỏi chuẩn → đi qua đúng các luật trả lời bằng dữ liệu đã có test.
// AI không viết số liệu nên không bịa được; JSON sai định dạng thì bỏ qua, chat chạy như cũ.
import { z } from 'zod';
import type { Config } from './config.js';
import { platformBase } from './kb.js';
import { traceHeaders } from './trace.js';
import { normalize } from './util.js';

export const INTENTS = [
  'hoi_gia', 'hoi_phong_trong', 'hoi_phong_cho_so_nguoi', 'hoi_tien_nghi', 'hoi_wc', 'hoi_view', 'hoi_giuong',
  'hoi_coc', 'hoi_huy', 'hoi_gio_nhan_tra', 'hoi_thu_cung', 'hoi_tre_em', 'hoi_dia_chi', 'hoi_dau_xe', 'hoi_bep', 'hoi_nguyen_can',
  'dat_phong', 'doi_y_dung', 'gap_nguoi', 'phan_nan', 'chao', 'khac',
] as const;

const NluSchema = z.object({
  y: z.array(z.enum(INTENTS)).min(1).max(4),
  phong: z.string().max(40).nullable().optional(),
  so_khach: z.number().int().min(1).max(50).nullable().optional(),
  tien_nghi: z.array(z.string().max(30)).max(5).optional(),
  gia_dinh: z.boolean().optional(), // "nếu đổi qua…", "so sánh thôi": chỉ hỏi, không đổi yêu cầu đặt
});
export type Nlu = z.infer<typeof NluSchema>;

const SYSTEM = `Đọc tin nhắn khách gửi homestay. CHỈ trả về một dòng JSON, không giải thích.
Khóa: "y" = danh sách ý định (1-4) trong: ${INTENTS.join(', ')}; "phong" = tên phòng khách nhắc (Bãi Trước, Bãi Sau, Bãi Dứa, Bãi Dâu) hoặc null; "so_khach" = số người hoặc null; "tien_nghi" = tiện nghi khách hỏi; "gia_dinh" = true nếu khách chỉ hỏi thử/so sánh ("nếu", "giả sử", "so sánh thôi").
Ví dụ:
"anh đi 2 người có phòng k e" → {"y":["hoi_phong_cho_so_nguoi"],"so_khach":2}
"nếu đổi qua Bãi Sau thì tổng bn e? phòng đó wc riêng k?" → {"y":["hoi_gia","hoi_wc"],"phong":"Bãi Sau","gia_dinh":true}
"cọc nhiêu e" → {"y":["hoi_coc"]}
"phòng nào có máy chiếu" → {"y":["hoi_tien_nghi"],"tien_nghi":["máy chiếu"]}
"cho mình nói chuyện với quản lý" → {"y":["gap_nguoi"]}`;

/** Lấy JSON đầu tiên trong câu AI trả về và kiểm tra đúng khuôn; sai thì null */
export function parseNlu(raw: string): Nlu | null {
  const t = raw.replace(/<think>[\s\S]*?<\/think>/g, '');
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    if (Array.isArray(j.y)) j.y = j.y.filter((x: unknown) => (INTENTS as readonly string[]).includes(String(x))).slice(0, 4);
    const r = NluSchema.safeParse(j);
    return r.success ? r.data : null;
  } catch { return null; }
}

// Ý định có dấu hiệu chữ rõ: model nhỏ hay nhầm "giá"↔"giờ", "WC"↔"giường". Đối chiếu với chữ thật trong câu khách:
// có chữ mà AI bỏ sót → thêm; AI đoán ra mà câu không có chữ nào liên quan → bỏ. Ý không có dấu hiệu thì giữ như AI hiểu.
// add: có chữ mà AI bỏ sót thì thêm. drop: AI đoán ra mà câu không có chữ nào liên quan thì bỏ (chỉ cho các ý hay bị nhầm).
const CUES: { y: (typeof INTENTS)[number]; re: RegExp; add: boolean; drop: boolean }[] = [
  { y: 'hoi_gia', re: /\bgia\b|nhieu tien|\btong\b|\bbn\b|tinh lai|bao nhieu(?! (nguoi|khach|dem|ngay|tuoi|phong|km|met|m\b|phut))/, add: true, drop: false },
  // AI nhỏ hay đoán câu lạ thành hỏi giá ("quán cafe ngắm hoàng hôn" → bảng giá): câu không có chữ nào về tiền thì bỏ ý hỏi giá
  { y: 'hoi_gia', re: /\bgia\b|tien|\bbn\b|bao nhieu|bao nhiu|nhieu|nhiu|\btong\b|\bre\b|re (nhat|hon)|\bmac\b|dat (qua|hon|nhat)|chi phi|\bphi\b|price|rate|cost|\bk\b|\btr\b|giam|khuyen mai|uu dai|\bcoc\b|tinh lai|bang gia/, add: false, drop: true },
  { y: 'hoi_wc', re: /ve sinh|\bwc\b|toilet|phong tam|nha tam/, add: true, drop: true },
  { y: 'hoi_giuong', re: /giuong|\bnem\b|\bbed\b/, add: true, drop: true },
  { y: 'hoi_view', re: /\bview\b|nhin ra|huong (ra )?bien|cua so/, add: true, drop: false },
  { y: 'hoi_coc', re: /\bcoc\b|deposit/, add: true, drop: false },
  { y: 'hoi_gio_nhan_tra', re: /\bgio\b|check ?in|check ?out|may h\b|luc may/, add: false, drop: true },
];
export function reconcileNlu(x: Nlu, text: string): Nlu {
  const t = normalize(text);
  let y = [...x.y];
  for (const c of CUES) {
    const hit = c.re.test(t);
    if (hit && c.add && !y.includes(c.y)) y.push(c.y);
    if (!hit && c.drop) y = y.filter((i) => i !== c.y);
  }
  if (!y.length) y = ['khac'];
  return { ...x, y: y.slice(0, 4) };
}

export const nluMode = (cfg: Config) => cfg.nluMode;

/** Hỏi AI hiểu câu khách. Lỗi, chậm, chưa cấu hình → null (chat chạy như cũ). */
export async function understand(cfg: Config, text: string, fetchImpl: typeof fetch = fetch, timeoutMs = cfg.nluTimeoutMs): Promise<{ nlu: Nlu | null; raw: string; ms: number } | null> {
  if (cfg.nluMode === 'off' || cfg.llmMode !== 'live' || !platformBase(cfg)) return null;
  const t0 = Date.now();
  try {
    const res = await fetchImpl(`${platformBase(cfg)}/chat/completions`, {
      method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      // x-thomas-purpose: nlu = lời gọi phụ (ra JSON): Platform không ép qua model trả lời khách đã gán cho key
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.llmApiKey}`, 'x-thomas-purpose': 'nlu', ...traceHeaders() },
      // model thường (không phải domain thomas-*): Platform không chèn lời dặn trả lời khách vào trước, prompt gọn
      body: JSON.stringify({ model: cfg.nluModel || cfg.llmModel, temperature: 0, max_tokens: 80, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: `${text.slice(0, 300)} /no_think` }] }),
    });
    if (!res.ok) return { nlu: null, raw: `HTTP ${res.status}`, ms: Date.now() - t0 };
    const j: any = await res.json();
    const raw = String(j.choices?.[0]?.message?.content ?? '');
    const p = parseNlu(raw);
    return { nlu: p && reconcileNlu(p, text), raw: raw.slice(0, 300), ms: Date.now() - t0 };
  } catch (e: any) { return { nlu: null, raw: String(e?.name ?? 'error'), ms: Date.now() - t0 }; }
}

/** Đổi kết quả hiểu thành các câu hỏi chuẩn mà luật dữ liệu đã trả lời được (mỗi ý một câu) */
export function toCanonical(x: Nlu): { y: (typeof INTENTS)[number]; q: string }[] {
  const p = x.phong ? ` ${x.phong}` : '';
  const out: { y: (typeof INTENTS)[number]; q: string }[] = [];
  const push = (y: (typeof INTENTS)[number], q: string) => out.push({ y, q });
  for (const y of x.y) {
    switch (y) {
      case 'hoi_gia': push('hoi_gia', `giá phòng${p} bao nhiêu`); break;
      case 'hoi_phong_cho_so_nguoi': push('hoi_phong_cho_so_nguoi', x.so_khach ? `phòng nào cho ${x.so_khach} người` : 'xem các phòng'); break;
      case 'hoi_tien_nghi': push('hoi_tien_nghi', x.tien_nghi?.length ? `${x.phong ? x.phong : 'phòng nào'} có ${x.tien_nghi.map((t) => (/phim|movie/i.test(t) ? 'máy chiếu' : t)).join(' và ')}` : `tiện nghi${p}`); break;
      case 'hoi_wc': push('hoi_wc', `${x.phong ?? 'phòng nào'} nhà vệ sinh riêng hay chung`); break;
      case 'hoi_view': push('hoi_view', `${x.phong ?? 'phòng nào'} view gì`); break;
      case 'hoi_giuong': push('hoi_giuong', `${x.phong ?? 'phòng nào'} giường gì`); break;
      case 'hoi_coc': push('hoi_coc', 'đặt cọc bao nhiêu'); break;
      case 'hoi_huy': push('hoi_huy', 'chính sách hủy phòng'); break;
      case 'hoi_gio_nhan_tra': push('hoi_gio_nhan_tra', 'giờ nhận phòng trả phòng'); break;
      case 'hoi_thu_cung': push('hoi_thu_cung', 'có cho mang thú cưng không'); break;
      case 'hoi_tre_em': push('hoi_tre_em', 'trẻ em có tính tiền không'); break;
      case 'hoi_dia_chi': push('hoi_dia_chi', 'địa chỉ ở đâu'); break;
      case 'hoi_dau_xe': push('hoi_dau_xe', 'có chỗ đậu ô tô không'); break;
      case 'hoi_bep': push('hoi_bep', 'có bếp không'); break;
      case 'hoi_nguyen_can': push('hoi_nguyen_can', 'thuê nguyên căn'); break;
      default: break; // đặt phòng, gặp người, phàn nàn, chào, hỏi phòng trống: luồng riêng xử lý, không đổi ở đây
    }
  }
  return out;
}
