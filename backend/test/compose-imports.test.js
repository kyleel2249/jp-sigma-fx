import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../app/src/main/java', import.meta.url));

// `weight` is a member of RowScope/ColumnScope. Importing it resolves to an internal symbol and breaks the APK build.
test('no Kotlin source imports the internal Compose weight symbol', () => {
  const offenders = readdirSync(root, { recursive: true })
    .filter((file) => file.endsWith('.kt'))
    .filter((file) => /^import androidx\.compose\.foundation\.layout\.weight\s*$/m.test(readFileSync(join(root, file), 'utf8')))
    .map((file) => relative(root, join(root, file)));
  assert.deepEqual(offenders, []);
});
