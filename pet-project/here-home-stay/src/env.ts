// Nạp file .env (nếu có) vào process.env. Biến đã đặt sẵn trong môi trường thì được ưu tiên.
// Dùng bộ đọc có sẵn của Node, không qua shell nên giá trị chứa ký tự $ (như mã băm mật khẩu) không bị cắt.
try { process.loadEnvFile('.env'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
