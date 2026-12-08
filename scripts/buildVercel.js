import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SRC_SHARED = path.join(ROOT, 'shared');
const DEST_SHARED = path.join(ROOT, 'public', 'shared');

fs.mkdirSync(DEST_SHARED, { recursive: true });

for (const entry of fs.readdirSync(SRC_SHARED)) {
  if (!entry.endsWith('.js')) continue;
  fs.copyFileSync(path.join(SRC_SHARED, entry), path.join(DEST_SHARED, entry));
}

console.log('Copied shared/*.js into public/shared/ for Vercel static serving.');
