import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

// Keep the raw write key in the local Worker file. Only a verifier goes to SQL.
const vars = 'apps/api/.dev.vars';
const output = 'supabase/.temp/history-setup.sql';
const migration = 'supabase/migrations/20261219000000_conversation_history.sql';
const sql = readFileSync(migration, 'utf8');
if (existsSync(vars) && !lstatSync(vars).isFile()) throw new Error('Expected a local Worker vars file.');
const config = existsSync(vars) ? readFileSync(vars, 'utf8') : '';
const existing = parseEnv(config).HISTORY_WRITE_KEY;
if (existing && !/^[0-9a-f]{64}$/.test(existing)) {
  throw new Error('Expected HISTORY_WRITE_KEY to be 64 lowercase hexadecimal characters.');
}
const key = existing || randomBytes(32).toString('hex');
if (!existing) {
  appendFileSync(vars, `\nHISTORY_WRITE_KEY=${key}\n`, { mode: 0o600 });
}

const digest = createHash('sha256').update(key, 'utf8').digest('hex');
mkdirSync('supabase/.temp', { recursive: true, mode: 0o700 });
writeFileSync(
  output,
  `begin;
${sql}
insert into private.history_config (key_hash) values (decode('${digest}', 'hex'));
notify pgrst, 'reload schema';
commit;
`,
  { mode: 0o600 },
);
console.log(
  `Prepared ${output} for a new history installation. Review it before applying it once in the Supabase SQL Editor.`,
);
