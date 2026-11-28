// Copies pdf.js font data (CJK character maps and standard fonts) into
// public/ so they're bundled with the app. Runs automatically before
// `npm run dev` and `npm run build`; the copies are not committed.
import { cpSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = dirname(require.resolve('pdfjs-dist/package.json'));
for (const dir of ['cmaps', 'standard_fonts']) {
  const dest = join('public', dir);
  if (!existsSync(dest)) cpSync(join(root, dir), dest, { recursive: true });
}
