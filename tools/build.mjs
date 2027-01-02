// Node 18+, no dependencies. Run from the repository root.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
const read = path => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const json = obj => JSON.stringify(obj, null, 2) + '\n';
const meta = JSON.parse(read('src/package.json'));
const script = read('src/tweak.js');
new Script(script);
const { prefs, ...summary } = meta;
const file = 'packages/' + meta.id + '-' + meta.version + '.json';
const payload = json({ ...meta, script });
const sha256 = createHash('sha256').update(payload).digest('hex');
const index = JSON.parse(read('repo.json'));
const item = index.packages.findIndex(p => p.id === meta.id);
if (item < 0) throw Error('Missing package entry');
index.packages[item] = { ...summary, file, sha256, icon: index.icon };
for (const [path, data] of [[file, payload], ['repo.json', json(index)]]) {
  if (process.argv.includes('--check')) {
    if (readFileSync(path, 'utf8') !== data) throw Error('Stale file: ' + path);
  } else writeFileSync(path, data);
}
console.log(file, sha256);
