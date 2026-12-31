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
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/\s+/g, ' ')
    .trim();
}

export const nowISO = (clock: Clock) => clock.now().toISOString();
