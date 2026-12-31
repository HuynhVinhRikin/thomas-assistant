#!/usr/bin/env node
// Lệnh chạy trên server:
//   node cli.js pull      → tải model qwen3:0.6b (có thanh tiến trình)
//   node cli.js status    → xem trạng thái model
//   node cli.js key <tên> → tạo API key mới cho người dùng ngoài
import { config } from './lib/config.js';
import * as ollama from './lib/ollama.js';
import * as keys from './lib/keys.js';
import * as auth from './lib/auth.js';

function ask(q, hidden) {
  return new Promise((res) => {
    process.stdout.write(q);
    let v = '';
    if (!hidden) { process.stdin.once('data', (d) => res(String(d).trim())); return; }
    process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
    const on = (c) => {
      for (const ch of c) {
        if (ch === '\r' || ch === '\n') { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', on); process.stdout.write('\n'); return res(v); }
        if (ch === '\u0003') process.exit(1);
        if (ch === '\u007f') v = v.slice(0, -1); else v += ch;
      }
    };
    process.stdin.on('data', on);
  });
}

const [cmd, ...rest] = process.argv.slice(2);
const mb = (n) => (n / 1048576).toFixed(0) + ' MB';

if (cmd === 'pull') {
  const info = await ollama.modelInfo();
  if (!info.ollama) { console.error(`✗ Không kết nối được Ollama tại ${config.ollamaUrl}. Cài Ollama (https://ollama.com) và chạy "ollama serve" trước.`); process.exit(1); }
  if (info.installed && !process.argv.includes('--force')) { console.log(`✓ ${config.model} đã có sẵn (${mb(info.size)}).`); process.exit(0); }
  await ollama.startPull();
  const t = setInterval(() => {
    const p = ollama.pull;
    if (p.state === 'running') process.stdout.write(`\r${p.status.slice(0, 30).padEnd(30)} ${p.total ? `${mb(p.completed)} / ${mb(p.total)} (${((p.completed / p.total) * 100).toFixed(0)}%)` : ''}   `);
  }, 500);
  while (ollama.pull.state === 'running') await new Promise((r) => setTimeout(r, 300));
  clearInterval(t);
  if (ollama.pull.state === 'error') { console.error('\n✗ ' + ollama.pull.error); process.exit(1); }
  console.log(`\n✓ Đã tải xong ${config.model}`);
} else if (cmd === 'status') {
  const i = await ollama.modelInfo();
  console.log(`Ollama: ${i.ollama ? 'chạy' : 'KHÔNG kết nối được'}\nModel ${config.model}: ${i.installed ? 'đã cài (' + mb(i.size) + ')' : 'chưa cài'}`);
} else if (cmd === 'admin') {
  const u = rest[0] || (await ask('Username: '));
  const p1 = process.env.ADMIN_PASSWORD || (await ask('Password (≥10 ký tự): ', true));
  if (!process.env.ADMIN_PASSWORD && p1 !== (await ask('Nhập lại password: ', true))) { console.error('✗ Hai lần nhập không khớp'); process.exit(1); }
  try { auth.setCredentials(u, p1); console.log('✓ Đã lưu tài khoản quản trị. Mọi phiên đăng nhập cũ bị đăng xuất.'); } catch (e) { console.error('✗ ' + e.message); process.exit(1); }
  process.exit(0);
} else if (cmd === 'key') {
  console.log(keys.createKey(rest.join(' ') || 'cli'));
  console.log('(Chỉ hiển thị một lần — hãy lưu lại.)');
} else {
  console.log('Dùng: node cli.js pull | status | admin [username] | key <tên>');
}
