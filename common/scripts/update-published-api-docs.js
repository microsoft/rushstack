// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');

const PUBLICATIONS_PATTERN = /^<!-- api-docs-publications: (.*) -->\r?\n?/gm;
const IGNORE_PUBLICATIONS_PATTERN = '^<!-- api-docs-publications:.*-->$';
const PAGES_PATH = 'websites/api.rushstack.io/docs/pages';
const NAVIGATION_PATH = 'websites/api.rushstack.io/data/api_nav.json';

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function validatePublication(publication) {
  if (
    !publication ||
    !Number.isSafeInteger(publication.sourceRunId) ||
    publication.sourceRunId <= 0 ||
    !Number.isSafeInteger(publication.runId) ||
    publication.runId <= 0 ||
    !Number.isSafeInteger(publication.definitionId) ||
    publication.definitionId <= 0 ||
    typeof publication.version !== 'string' ||
    !publication.version
  ) {
    throw new Error('Invalid API publication provenance.');
  }
}

function readPublications(index) {
  const matches = [...index.matchAll(PUBLICATIONS_PATTERN)];
  if (matches.length > 1) {
    throw new Error('Duplicate API publication provenance.');
  }

  const publications = matches.length ? JSON.parse(matches[0][1]) : {};
  if (!publications || Array.isArray(publications) || typeof publications !== 'object') {
    throw new Error('Invalid API publication provenance map.');
  }
  Object.values(publications).forEach(validatePublication);
  return Object.assign(Object.create(null), publications);
}

function pageIds(node) {
  if (node.type === 'category' && Array.isArray(node.items)) {
    return node.items.flatMap(pageIds);
  }
  if (
    node.type !== 'doc' ||
    typeof node.id !== 'string' ||
    !node.id.startsWith('pages/') ||
    path.posix.normalize(node.id) !== node.id ||
    node.id.includes('\\')
  ) {
    throw new Error('Invalid API navigation entry.');
  }
  return [node.id];
}

function packageNodes(snapshot) {
  const nodes = new Map();
  for (const node of snapshot.navigation.items) {
    if (node.id !== 'pages/index') {
      if (typeof node.label !== 'string' || nodes.has(node.label)) {
        throw new Error('Invalid or duplicate API navigation package.');
      }
      nodes.set(node.label, node);
    }
  }
  return nodes;
}

function readSnapshot(repoPath) {
  const navigation = readJson(path.join(repoPath, NAVIGATION_PATH));
  const pages = new Map();
  for (const id of pageIds(navigation)) {
    pages.set(id, fs.readFileSync(path.join(repoPath, PAGES_PATH, `${id.slice(6)}.md`), 'utf8'));
  }
  if (!pages.has('pages/index')) {
    throw new Error('API navigation has no index page.');
  }
  return { navigation, pages };
}

function indexRows(snapshot) {
  const text = snapshot.pages.get('pages/index').replace(PUBLICATIONS_PATTERN, '');
  const start = text.indexOf('<tbody>') + '<tbody>'.length;
  const end = text.lastIndexOf('</tbody>');
  if (start < '<tbody>'.length || end < start) {
    throw new Error('API Documenter index has no package table.');
  }

  const rows = new Map();
  const body = text.slice(start, end);
  let depth = 0;
  let rowStart;
  let firstRowStart;
  let firstRowEnd;
  let secondRowStart;
  let lastRowEnd = 0;
  for (const match of body.matchAll(/<tr>|<\/tr>/g)) {
    if (match[0] === '<tr>') {
      if (depth++ === 0) {
        rowStart = match.index;
        if (firstRowStart === undefined) firstRowStart = rowStart;
        else if (secondRowStart === undefined) secondRowStart = rowStart;
      }
    } else if (--depth === 0) {
      lastRowEnd = match.index + match[0].length;
      if (firstRowEnd === undefined) firstRowEnd = lastRowEnd;
      const row = body.slice(rowStart, lastRowEnd);
      const packageName = row.match(/^<tr><td>\s*\[([^\]\r\n]+)\]\([^)\r\n]+\)/)?.[1];
      if (!packageName || rows.has(packageName)) {
        throw new Error('Invalid or duplicate API Documenter package table row.');
      }
      rows.set(packageName, row);
    }
    if (depth < 0) throw new Error('Invalid API Documenter package table.');
  }
  const packages = packageNodes(snapshot);
  if (depth !== 0 || rows.size !== packages.size || [...packages.keys()].some((name) => !rows.has(name))) {
    throw new Error('API Documenter package table does not match navigation.');
  }
  return {
    prefix: text.slice(0, start + (firstRowStart || 0)),
    suffix: text.slice(start + lastRowEnd),
    separator: secondRowStart === undefined ? '\n' : body.slice(firstRowEnd, secondRowStart),
    rows
  };
}

function mergeSnapshots(previous, incoming, candidates) {
  const publications = readPublications(previous.pages.get('pages/index'));
  const previousPackages = packageNodes(previous);
  const incomingPackages = packageNodes(incoming);
  const selected = [];
  for (const [name, publication] of Object.entries(candidates)) {
    validatePublication(publication);
    if (!incomingPackages.has(name)) {
      throw new Error(`Published API package is missing from generated navigation: ${name}`);
    }
    const current = publications[name];
    if (current && current.sourceRunId === publication.sourceRunId && current.version !== publication.version) {
      throw new Error(`Conflicting package versions for the same API input: ${name}`);
    }
    // A replay of an older packaging input must not replace newer published APIs.
    if (
      current &&
      (current.sourceRunId > publication.sourceRunId ||
        (current.sourceRunId === publication.sourceRunId && current.runId >= publication.runId))
    ) {
      continue;
    }
    selected.push(name);
  }
  if (!selected.length) return previous;

  const oldIndex = indexRows(previous);
  const newIndex = indexRows(incoming);
  const pages = new Map(previous.pages);
  for (const name of selected) {
    if (previousPackages.has(name)) {
      pageIds(previousPackages.get(name)).forEach((id) => pages.delete(id));
    }
    const node = incomingPackages.get(name);
    for (const id of pageIds(node)) {
      if (!incoming.pages.has(id)) throw new Error(`Generated API page is missing: ${id}`);
      pages.set(id, incoming.pages.get(id));
    }
    previousPackages.set(name, node);
    oldIndex.rows.set(name, newIndex.rows.get(name));
    publications[name] = candidates[name];
  }

  const sortedPackages = [...previousPackages].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const navigation = {
    ...previous.navigation,
    items: [
      previous.navigation.items.find((node) => node.id === 'pages/index'),
      ...sortedPackages.map(([, node]) => node)
    ]
  };
  // Keep other packages' index descriptions as well as their pages and navigation.
  const index =
    oldIndex.prefix +
    sortedPackages.map(([name]) => oldIndex.rows.get(name)).join(oldIndex.separator) +
    oldIndex.suffix;
  const provenance = JSON.stringify(Object.fromEntries(Object.entries(publications).sort()));
  pages.set('pages/index', `${index}<!-- api-docs-publications: ${provenance} -->\n`);
  return { navigation, pages };
}

function writeSnapshot(repoPath, snapshot) {
  const pagesFolder = path.join(repoPath, PAGES_PATH);
  fs.rmSync(pagesFolder, { recursive: true, force: true });
  for (const [id, content] of snapshot.pages) {
    const filePath = path.join(pagesFolder, `${id.slice(6)}.md`);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }
  fs.writeFileSync(path.join(repoPath, NAVIGATION_PATH), `${JSON.stringify(snapshot.navigation, null, 2)}\n`);
}

function updateBranch({ repoPath, apiJsonFolder, manifestPath, branchName, runId, definitionId, commitMessage }) {
  if (
    !Number.isSafeInteger(runId) ||
    runId <= 0 ||
    !Number.isSafeInteger(definitionId) ||
    definitionId <= 0
  ) {
    throw new Error('Positive publishing run and definition IDs are required.');
  }
  const git = (...args) =>
    execFileSync('git', args, { cwd: repoPath, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
  git('check-ref-format', '--branch', branchName);
  const manifest = readJson(manifestPath);
  if (
    !Number.isSafeInteger(manifest.sourceRunId) ||
    manifest.sourceRunId <= 0 ||
    !manifest.packages ||
    Array.isArray(manifest.packages) ||
    typeof manifest.packages !== 'object' ||
    Object.values(manifest.packages).some((version) => typeof version !== 'string' || !version)
  ) {
    throw new Error('Invalid released-packages manifest.');
  }

  const initial = readSnapshot(repoPath);
  const siteFolder = path.join(repoPath, 'websites/api.rushstack.io');
  const { updateApiDocs } = require(path.join(siteFolder, 'scripts/update-api-docs.js'));
  updateApiDocs(apiJsonFolder, siteFolder);
  const generated = readSnapshot(repoPath);
  writeSnapshot(repoPath, initial);
  const generatedPackages = packageNodes(generated);
  const candidates = Object.fromEntries(
    Object.entries(manifest.packages)
      .filter(([name]) => generatedPackages.has(name))
      .map(([name, version]) => [
        name,
        { sourceRunId: manifest.sourceRunId, runId, definitionId, version }
      ])
  );
  Object.values(candidates).forEach(validatePublication);

  git('config', '--local', 'user.email', 'rushbot@users.noreply.github.com');
  git('config', '--local', 'user.name', 'Rushbot');
  const branchRef = `refs/heads/${branchName}`;
  const remoteHead = () => git('ls-remote', 'origin', branchRef).split('\t')[0];
  for (let attempt = 0; attempt < 5; attempt++) {
    git('fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    const expectedHead = remoteHead();
    if (expectedHead) git('fetch', 'origin', expectedHead);
    git('checkout', '--detach', 'origin/main');
    const main = readSnapshot(repoPath);
    let snapshot = main;
    if (expectedHead) {
      git('checkout', '--detach', expectedHead);
      const pending = readSnapshot(repoPath);
      const pendingPublications = readPublications(pending.pages.get('pages/index'));
      if (!Object.keys(pendingPublications).length) {
        console.log('Rebuilding the unverified legacy API branch from main.');
      }
      snapshot = mergeSnapshots(main, pending, pendingPublications);
    }
    snapshot = mergeSnapshots(snapshot, generated, candidates);
    git('checkout', '--detach', 'origin/main');
    writeSnapshot(repoPath, snapshot);

    const build = spawnSync(
      process.execPath,
      ['common/scripts/install-run-rush.js', 'build', '--to', 'api.rushstack.io', '--verbose'],
      { cwd: repoPath, stdio: 'inherit' }
    );
    if (build.error) throw build.error;
    if (build.signal || build.status !== 0) throw new Error('The reconciled API documentation build failed.');

    git('add', '--', PAGES_PATH, NAVIGATION_PATH);
    git('diff', '--exit-code');
    if (git('ls-files', '--others', '--exclude-standard')) {
      throw new Error('API generation changed files outside the generated pages and navigation.');
    }
    git('commit', '--allow-empty', '-m', commitMessage);
    const push = spawnSync(
      'git',
      ['push', 'origin', `HEAD:${branchRef}`, `--force-with-lease=${branchRef}:${expectedHead}`],
      { cwd: repoPath, stdio: 'inherit' }
    );
    if (push.error) throw push.error;
    if (!push.signal && push.status === 0) {
      const diff = spawnSync(
        'git',
        ['diff', '--quiet', `--ignore-matching-lines=${IGNORE_PUBLICATIONS_PATTERN}`, 'origin/main...HEAD'],
        { cwd: repoPath, stdio: 'inherit' }
      );
      if (diff.error) throw diff.error;
      if (diff.signal || ![0, 1].includes(diff.status)) throw new Error('Unable to compare API documentation.');
      console.log(`##vso[task.setvariable variable=HasChanges]${diff.status === 1}`);
      return;
    }
    if (remoteHead() === expectedHead) throw new Error('The API branch push failed without a lease conflict.');
    console.log('The API branch changed during generation; reconciling the latest snapshot and retrying.');
  }
  throw new Error('The API branch changed during all five attempts. Retry the pipeline.');
}

if (require.main === module) {
  const { values } = parseArgs({
    options: Object.fromEntries(
      [
        'repo-path',
        'api-json-folder',
        'manifest-path',
        'branch-name',
        'run-id',
        'definition-id',
        'commit-message'
      ].map((name) => [name, { type: 'string' }])
    )
  });
  for (const [name, option] of Object.entries(values)) {
    if (!option) throw new Error(`Missing value for --${name}.`);
  }
  for (const name of ['repo-path', 'api-json-folder', 'manifest-path', 'branch-name', 'run-id', 'definition-id']) {
    if (!values[name]) throw new Error(`Missing required option: --${name}.`);
  }
  updateBranch({
    repoPath: path.resolve(values['repo-path']),
    apiJsonFolder: path.resolve(values['api-json-folder']),
    manifestPath: path.resolve(values['manifest-path']),
    branchName: values['branch-name'],
    runId: Number(values['run-id']),
    definitionId: Number(values['definition-id']),
    commitMessage: values['commit-message'] || 'docs: update API documentation'
  });
}

module.exports = { mergeSnapshots, readPublications, updateBranch };
