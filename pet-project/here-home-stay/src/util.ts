import { randomBytes } from 'node:crypto';
import type { Config } from './config.js';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export interface Clock { now(): Date }
export const systemClock: Clock = { now: () => new Date() };

/** YYYY-MM-DD theo múi giờ homestay */
export function todayISO(cfg: Config, clock: Clock): string {
  return clock.now().toLocaleDateString('en-CA', { timeZone: cfg.timezone });
}

export const newId = (bytes = 18) => randomBytes(bytes).toString('base64url');

/** Bỏ dấu, hạ chữ thường: dùng để so khớp từ khóa tiếng Việt */
export function normalize(s: string): string {
  return slang(s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/\s+/g, ' ')
    .trim());
}

// Chuẩn hóa chữ chat: viết tắt, gõ thiếu, số bằng chữ ("phog" → phong, "2 ng" → 2 nguoi, "hai người" → 2 nguoi, "cso" → co).
// Chạy trên chữ đã bỏ dấu, chỉ thay nguyên từ, để mọi luật phía sau (ngày, số khách, ý định) đọc được câu khách gõ nhanh.
// Thêm từ mới ở đây khi gặp (bộ test Natural Language Robustness trong qa/qa-tesc.md). Không đổi "sau"/"bay" (Bãi Sau, bay).
const NUM_WORD: Record<string, string> = { mot: '1', hai: '2', ba: '3', bon: '4', nam: '5', muoi: '10' };
const SLANG: [RegExp, string][] = [
  [/\b(phog|fong|phongg|phonh)\b/g, 'phong'],
  [/\b(\d{1,2}) ?ng\b/g, '$1 nguoi'],
  [/(?<!bai )\b(mot|hai|ba|bon|nam|muoi) (nguoi|khach|dem|phong|dua|ban)\b/g, '§$1§ $2'],
  [/\bcso\b/g, 'co'], [/\b(dc|dk|dcj)\b/g, 'duoc'], [/\b(dt|so dt)\b/g, 'so dien thoai'], [/\blun\b/g, 'luon'],
  [/\bsg\b/g, 'sai gon'], [/\bve sin\b/g, 've sinh'], [/\bvs (rieng|chung)\b/g, 've sinh $1'], [/\bvs\b/g, 'va'],
  [/\bnhiu\b/g, 'nhieu'], [/\bbao nhiu\b/g, 'bao nhieu'], [/\b(hk|hok|khum|hem)\b/g, 'khong'],
];
function slang(t: string): string {
  for (const [re, to] of SLANG) t = t.replace(re, to);
  return t.replace(/§(\w+)§/g, (_, w) => NUM_WORD[w] ?? w);
}

export const nowISO = (clock: Clock) => clock.now().toISOString();
