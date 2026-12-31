import '../src/env.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { seedIfEmpty } from '../src/knowledge.js';

const cfg = loadConfig();
const db = openDb(cfg.databasePath);
const fileIdx = process.argv.indexOf('--file');
const file = fileIdx > 0 ? process.argv[fileIdx + 1] : null;
const demo = process.argv.includes('--demo');
const force = process.argv.includes('--force');
const seedFile = file ?? (demo ? 'data/homestay.demo.json' : 'data/homestay.example.json');
const hasData = !!db.prepare("SELECT 1 FROM kv WHERE key = 'homestay'").get();
if (hasData && !force && (demo || file)) {
  console.error(`Database ${cfg.databasePath} đã có dữ liệu homestay. Chạy lại sẽ GHI ĐÈ dữ liệu đó.\nNếu đúng ý, thêm --force. Nếu chỉ muốn thử, đổi DATABASE_PATH sang file khác.`);
  process.exit(1);
}
seedIfEmpty(db, seedFile, force || demo || !!file);
console.log(`Đã khởi tạo ${cfg.databasePath} từ ${seedFile}`);
