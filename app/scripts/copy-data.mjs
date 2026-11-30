// Copies the shared data (text, explanations, timings, font) from ../data into public/data
// so the app bundle carries it. public/data is generated; edit the files in ../data.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', '..', 'data');
const dest = join(here, '..', 'public', 'data');
mkdirSync(dest, { recursive: true });
for (const f of ['data.json', 'content.json', 'timings.json', 'Taamey_D.woff2']) {
  const from = join(src, f);
  if (existsSync(from)) copyFileSync(from, join(dest, f));
  else if (f !== 'timings.json') throw new Error(`missing ${from}`);
}
console.log('data copied to public/data');
