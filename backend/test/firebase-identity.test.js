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
  const ci = read('.github/workflows/ci.yml');
  assert.ok(ci.includes(`const expectedPackage = '${applicationId}'`));
  assert.ok(ci.includes(`EXPECTED_PACKAGE: ${applicationId}\n`));
  assert.equal(applicationId, 'com.scalper.bot', 'changing the app ID stops installed apps updating');
  assert.equal(JSON.parse(read('.firebaserc')).projects.default, services.project_info.project_id);
});
