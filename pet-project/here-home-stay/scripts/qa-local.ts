// Chạy nhanh các câu khách trên máy (dữ liệu Here, không LLM, không CRM) để tái hiện lỗi từ phiếu test.
// Chỉ chạy bằng tsx trên máy dev (dùng tests/helpers): tsconfig loại file này khỏi bản build, vì server không có thư mục tests/.
// Dùng: npx tsx scripts/qa-local.ts "câu 1" "câu 2" -- "phiên mới câu 1" ...   ("--" = mở phiên chat mới)
import { makeCtx } from '../tests/helpers.js';
import { seedIfEmpty } from '../src/knowledge.js';
import { handleChat } from '../src/chat.js';
const ctx = makeCtx();
seedIfEmpty(ctx.db, 'data/homestay.herevt.json', true);
if (!process.env.QA_TEST_CLOCK) ctx.clock = { now: () => new Date('2027-01-02T03:00:00Z') };
let cid: string | null = null;
for (const m of process.argv.slice(2)) {
  if (m === '--') { cid = null; console.log('---- phiên mới'); continue; }
  const r: any = await handleChat(ctx, { conversationId: cid, message: m });
  cid = r.conversationId;
  console.log(`> ${m}\n[${r.source}] ${r.reply.replace(/\n/g, '\n    ')}${r.quickReplies?.length ? `\n    (nút: ${r.quickReplies.join(' | ')})` : ''}\n`);
}
