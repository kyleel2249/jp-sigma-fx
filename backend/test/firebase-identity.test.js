import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('app package, Firebase file and backend project are reconciled', () => {
  const services = JSON.parse(read('app/google-services.json'));
  const applicationId = read('app/build.gradle.kts').match(/applicationId = "([^"]+)"/)[1];
  const packages = services.client.map((c) => c.client_info.android_client_info.package_name);
  assert.ok(packages.includes(applicationId), `${applicationId} is not in google-services.json`);
  assert.equal(read('backend/wrangler.toml').match(/^FIREBASE_PROJECT_ID = "([^"]+)"/m)[1], services.project_info.project_id);
  assert.ok(read('.github/workflows/ci.yml').includes(`const expectedPackage = '${applicationId}'`));
});
