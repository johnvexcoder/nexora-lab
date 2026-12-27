// Writes the docker-compose.yml of a release: the one of the source code, but
// with the published images instead of building them.
//
//   node scripts/release-compose.mjs backend=<image> frontend=<image> > docker-compose.yml
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const images = Object.fromEntries(process.argv.slice(2).map((arg) => [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]));
const compose = parseDocument(readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8'));

for (const service of compose.get('services').items) {
  const name = String(service.key);
  if (!service.value.has('build')) continue;
  if (!/^[\w./-]+(:[\w.-]+)?@sha256:[0-9a-f]{64}$/.test(images[name] ?? '')) throw new Error(`Say which image ${name} is, with its digest: ${name}=ghcr.io/…:1.2.3@sha256:…`);
  service.value.delete('build');
  service.value.items.unshift(compose.createPair('image', images[name]));
}
process.stdout.write(compose.toString({ lineWidth: 0, flowCollectionPadding: false }));
