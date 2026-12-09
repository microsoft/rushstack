// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { createServer } = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

function getBashStep(fileName, index = 0) {
  const text = fs.readFileSync(path.join(__dirname, '../templates', fileName), 'utf8');
  const scripts = [...text.matchAll(/^  - bash: \|\r?\n((?: {6}[^\r\n]*\r?\n|\r?\n)+)/gm)];
  assert.ok(scripts[index], `Missing Bash step ${index} in ${fileName}`);
  return scripts[index][1]
    .split(/\r?\n/)
    .map((line) => line.slice(6))
    .join('\n');
}

function runBash(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', ['-c', script], {
      env: { ...process.env, ...env },
      timeout: 10000
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data) => {
      stdout += data;
    });
    child.stderr.on('data', (data) => {
      stderr += data;
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      resolve({ code, signal, stdout, stderr });
    });
  });
}

async function lookup(t, response, env = {}) {
  const requests = [];
  const server = createServer((request, result) => {
    requests.push({ url: new URL(request.url, 'http://localhost'), headers: request.headers });
    result.writeHead(response.status || 200, { 'Content-Type': 'application/json' });
    result.end(typeof response.body === 'string' ? response.body : JSON.stringify(response.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const result = await runBash(getBashStep('find-tagged-pipeline-run.yaml'), {
    SYSTEM_COLLECTIONURI: `http://127.0.0.1:${server.address().port}/collection/`,
    SYSTEM_ACCESSTOKEN: 'test-access-token',
    PIPELINE_ID: '44',
    TEAM_PROJECT: 'Project with spaces',
    BUILD_TAG: 'bump-versions|head+sha',
    RUN_ID: '',
    NO_PROXY: '127.0.0.1',
    no_proxy: '127.0.0.1',
    ...env
  });
  assert.equal(result.signal, null, result.stderr);
  assert.ok(!(result.stdout + result.stderr).includes('test-access-token'));
  return { ...result, requests };
}

function build(overrides = {}) {
  return { id: 123, definition: { id: 44 }, tags: ['bump-versions|head+sha'], ...overrides };
}

test('finds the newest tagged run with encoded project/tag and authenticated requests', async (t) => {
  const { code, stdout, requests } = await lookup(t, { body: { count: 1, value: [build()] } });
  assert.equal(code, 0);
  assert.match(stdout, /variable=Found;isOutput=true]true/);
  assert.match(stdout, /variable=RunId;isOutput=true]123/);
  assert.equal(requests.length, 1);
  const [{ url, headers }] = requests;
  assert.equal(url.pathname, '/collection/Project%20with%20spaces/_apis/build/builds');
  assert.equal(url.searchParams.get('tagFilters'), 'bump-versions|head+sha');
  assert.equal(url.searchParams.get('definitions'), '44');
  assert.equal(url.searchParams.get('queryOrder'), 'finishTimeDescending');
  assert.equal(url.searchParams.get('$top'), '1');
  assert.equal(headers.authorization, 'Bearer test-access-token');
});

test('verifies the exact publishing run rather than falling back to another run', async (t) => {
  const { code, stdout, requests } = await lookup(t, { body: build() }, { RUN_ID: '123' });
  assert.equal(code, 0);
  assert.match(stdout, /variable=Found;isOutput=true]true/);
  assert.match(stdout, /variable=RunId;isOutput=true]123/);
  assert.equal(requests[0].url.pathname, '/collection/Project%20with%20spaces/_apis/build/builds/123');
});

test('treats a missing tagged run and an untagged exact run as explicit no-ops', async (t) => {
  await t.test('no latest tagged run', async (t) => {
    const { code, stdout } = await lookup(t, { body: { count: 0, value: [] } });
    assert.equal(code, 0);
    assert.match(stdout, /variable=Found;isOutput=true]false/);
    assert.doesNotMatch(stdout, /variable=RunId;/);
  });

  await t.test('exact run has not published', async (t) => {
    const { code, stdout } = await lookup(t, { body: build({ tags: [] }) }, { RUN_ID: '123' });
    assert.equal(code, 0);
    assert.match(stdout, /does not have tag/);
    assert.doesNotMatch(stdout, /variable=Found;isOutput=true]true/);
  });
});

test('does not turn API failures or mismatched identities into successful lookups', async (t) => {
  const cases = [
    ['permission denied', { status: 403, body: { message: 'Forbidden' } }, {}],
    ['invalid builds response', { body: { message: 'not a builds response' } }, {}],
    ['mismatched definition', { body: build({ definition: { id: 45 } }) }, { RUN_ID: '123' }],
    ['mismatched run', { body: build({ id: 124 }) }, { RUN_ID: '123' }],
    ['unmatched filtered tag', { body: { count: 1, value: [build({ tags: [] })] } }, {}]
  ];
  for (const [label, response, env] of cases) {
    await t.test(label, async (t) => {
      const { code, stdout, stderr } = await lookup(t, response, env);
      assert.notEqual(code, 0, stdout + stderr);
      assert.match(stdout + stderr, /##\[error]/);
      assert.doesNotMatch(stdout, /variable=Found;isOutput=true]true/);
    });
  }
});

test('preserves the version-bump caller outputs and its legitimate no-publish paths', async (t) => {
  const script = getBashStep('find-bump-pipeline-run.yaml', 1).replaceAll(
    '${{ parameters.PipelineId }}',
    '10'
  );
  const env = { PR_FOUND: 'true', BUILD_FOUND: 'true', BUILD_ID: '123', HEAD_SHA: 'head-sha' };
  const result = await runBash(script, env);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /variable=BumpPipelineDefinitionId;isOutput=true]10/);
  assert.match(result.stdout, /variable=IsVersionBumpMerge;isOutput=true]true/);
  assert.match(result.stdout, /variable=BumpPipelineRunId;isOutput=true]123/);
  assert.match(result.stdout, /variable=BumpCommitSha;isOutput=true]head-sha/);

  for (const overrides of [{ PR_FOUND: 'false' }, { BUILD_FOUND: 'false' }]) {
    const skipped = await runBash(script, { ...env, ...overrides });
    assert.equal(skipped.code, 0, skipped.stderr);
    assert.doesNotMatch(skipped.stdout, /variable=IsVersionBumpMerge;isOutput=true]true/);
  }

  const invalid = await runBash(script, { ...env, BUILD_FOUND: 'invalid' });
  assert.notEqual(invalid.code, 0);
  assert.match(invalid.stdout, /##\[error]/);
});

function createGitHubTools(t, existingPr) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-pr-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const log = path.join(folder, 'requests.jsonl');
  fs.writeFileSync(log, '');
  fs.writeFileSync(
    path.join(folder, 'git'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.join(' ') === 'remote get-url origin') {
  console.log('https://github.com/example/repo.git');
} else if (args[0] === 'config') {
  console.log('http.https://github.com/.extraheader AUTHORIZATION: basic fixture-token');
} else if (args[0] === 'push') {
  fs.appendFileSync(process.env.MOCK_REQUEST_LOG, JSON.stringify({ push: args }) + '\\n');
} else {
  process.exit(1);
}
`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(folder, 'curl'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const method = args.includes('-X') ? args[args.indexOf('-X') + 1] : 'GET';
const url = args.find((arg) => arg.startsWith('https://api.github.com/'));
const data = args.includes('-d') ? JSON.parse(args[args.indexOf('-d') + 1]) : undefined;
fs.appendFileSync(process.env.MOCK_REQUEST_LOG, JSON.stringify({ method, url, data }) + '\\n');
if (method === 'GET') {
  console.log((process.env.MOCK_EXISTING_PR === 'true' ? '[{"number":12}]' : '[]') + '\\n200');
} else {
  console.log('{"number":12}\\n' + (method === 'POST' ? '201' : '200'));
}
`,
    { mode: 0o755 }
  );
  return {
    env: {
      PATH: `${folder}${path.delimiter}${process.env.PATH}`,
      MOCK_REQUEST_LOG: log,
      MOCK_EXISTING_PR: String(existingPr),
      PR_TITLE: 'Docs "title"',
      PR_BODY: 'A quoted "body"\\nwith details.'
    },
    requests: () =>
      fs
        .readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
  };
}

function renderPrScript(fileName) {
  return getBashStep(fileName)
    .replaceAll('${{ parameters.BranchName }}', 'automated/update-api-docs')
    .replaceAll('${{ parameters.TargetBranch }}', 'main');
}

test('create-only helper updates the one existing PR without pushing the branch', async (t) => {
  const { env, requests } = createGitHubTools(t, true);
  const result = await runBash(renderPrScript('create-github-pr.yaml'), env);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const recorded = requests();
  assert.deepEqual(
    recorded.map(({ method }) => method),
    ['GET', 'PATCH']
  );
  assert.equal(recorded[1].url, 'https://api.github.com/repos/example/repo/pulls/12');
  assert.deepEqual(recorded[1].data, { body: env.PR_BODY });
});

test('combined helper still pushes and creates a PR with unchanged caller fields', async (t) => {
  const { env, requests } = createGitHubTools(t, false);
  const pushed = await runBash(renderPrScript('push-and-create-github-pr.yaml'), env);
  assert.equal(pushed.code, 0, pushed.stdout + pushed.stderr);
  const created = await runBash(renderPrScript('create-github-pr.yaml'), env);
  assert.equal(created.code, 0, created.stdout + created.stderr);
  const recorded = requests();
  assert.deepEqual(recorded[0].push, ['push', 'origin', 'automated/update-api-docs', '--force']);
  assert.equal(recorded[2].method, 'POST');
  assert.deepEqual(recorded[2].data, {
    title: env.PR_TITLE,
    body: env.PR_BODY,
    head: 'automated/update-api-docs',
    base: 'main'
  });
});
