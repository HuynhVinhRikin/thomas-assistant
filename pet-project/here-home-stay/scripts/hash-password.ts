import { hashPassword } from '../src/auth.js';
const pw = process.argv[2];
if (!pw || pw.length < 8) { console.error('Dùng: npm run hash-password -- "mat-khau-it-nhat-8-ky-tu"'); process.exit(1); }
console.log(hashPassword(pw));
