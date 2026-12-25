import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const css = fs.readFileSync(path.join(dir, 'src/ui.css'), 'utf8');
const modemJs = fs.readFileSync(path.join(dir, 'src/modem.js'), 'utf8')
  .replace(/^export\s+/gm, '');
const qrJs = fs.readFileSync(path.join(dir, 'src/qr.js'), 'utf8')
  .replace(/^export\s+/gm, '');
const appJs = fs.readFileSync(path.join(dir, 'src/app.js'), 'utf8')
  .replace(/import\s*\{[\s\S]*?\}\s*from\s*'\.\/modem\.js';\s*/, '')
  .replace(/import\s*\{[\s\S]*?\}\s*from\s*'\.\/qr\.js';\s*/, '');
const tpl = fs.readFileSync(path.join(dir, 'src/template.html'), 'utf8');

const combinedJs = `(() => {\n'use strict';\n// === SONICDROP DSP ENGINE (inlined from src/modem.js) ===\n${modemJs}\n\n// === ZERO-DEP QR ENGINE (inlined from src/qr.js) ===\n${qrJs}\n\n// === SONICDROP STUDIO UI (inlined from src/app.js) ===\n${appJs}\n})();`;

const html = tpl
  .replace('/* __INLINE_CSS__ */', () => css)
  .replace('/* __INLINE_JS__ */', () => combinedJs);

fs.writeFileSync(path.join(dir, 'sonicdrop.html'), html, 'utf8');
fs.writeFileSync(path.join(dir, 'index.html'), html, 'utf8');

const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
console.log(`Built standalone sonicdrop.html & index.html (${kb} KB, zero external dependencies).`);
