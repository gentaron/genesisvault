// Run only after Astro/Sentry finish, on ephemeral build output.
import { lstatSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function clean(dir) {
  if (lstatSync(dir).isSymbolicLink()) throw new Error('Unsafe output directory');
  for (const file of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, file.name);
    if (file.isSymbolicLink()) throw new Error('Unsafe output entry');
    if (file.isDirectory()) clean(path);
    else if (file.name.endsWith('.map')) unlinkSync(path);
    else if (/\.(js|mjs|css)$/.test(path)) {
      const original = readFileSync(path, 'utf8');
      const cleanText = original.replace(
        /^(?:\/\/[#@] sourceMappingURL=[^\r\n]+|\/\*# sourceMappingURL=[^\r\n]*?\*\/)\s*$/gm,
        '',
      );
      if (original !== cleanText) writeFileSync(path, cleanText);
    }
  }
}
clean('dist');
