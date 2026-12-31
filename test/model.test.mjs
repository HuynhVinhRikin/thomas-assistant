import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let dir, M;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-'));
  process.env.DATA_DIR = dir; process.env.MODEL = 'qwen3:0.6b';
  M = await import('../lib/model.js?t=' + Date.now());
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'model.json'), 'utf8')).model; } catch { return null; } };

test('MODEL-01 chọn từ danh sách luôn được lưu, kể cả khi trùng MODEL trong .env', () => {
  assert.equal(M.activeModel(), 'qwen3:0.6b');
  M.setActiveModel('qwen3:1.7b'); assert.equal(saved(), 'qwen3:1.7b');
  M.setActiveModel('qwen3:0.6b'); assert.equal(M.activeModel(), 'qwen3:0.6b');
  assert.equal(saved(), 'qwen3:0.6b'); // trước đây bước này xóa file và để .env quyết định
});

test('MODEL-02 ensureActive: giữ model đang dùng nếu còn; mất thì chọn model của .env, rồi model đầu danh sách', () => {
  M.setActiveModel('qwen3:1.7b');
  assert.equal(M.ensureActive(['qwen3:0.6b', 'qwen3:1.7b']), 'qwen3:1.7b');
  assert.equal(M.ensureActive(['qwen3:0.6b', 'gemma3:1b']), 'qwen3:0.6b');
  M.setActiveModel('qwen3:1.7b');
  assert.equal(M.ensureActive(['gemma3:1b', 'llama3.2:1b']), 'gemma3:1b');
  assert.equal(M.ensureActive([]), 'gemma3:1b'); // chưa liệt kê được thì không đổi
});

test('MODEL-03 tên model sai bị từ chối', () => {
  assert.throws(() => M.setActiveModel('bad name; rm'), /không hợp lệ/);
});
