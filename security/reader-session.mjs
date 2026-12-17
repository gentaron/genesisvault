// Only used by the server function when no persistent key is configured.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('.reader-runtime', { recursive: true });
writeFileSync('.reader-runtime/session.key', randomBytes(48).toString('hex'), { mode: 0o600 });
