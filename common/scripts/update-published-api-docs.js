// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { isDeepStrictEqual, parseArgs } = require('node:util');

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
    (publication.sourceCommit !== undefined &&
      (typeof publication.sourceCommit !== 'string' || !/^[a-f0-9]{40}$/.test(publication.sourceCommit))) ||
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

function validateApiCoverage(snapshot, missingApiPackages) {
  const documentedPackages = packageNodes(snapshot);
  for (const name of missingApiPackages) {
    if (documentedPackages.has(name)) {
      throw new Error(`The published API input is missing a released documented package: ${name}`);
    }
  }
}

function readSnapshot(repoPath) {
  const navigationText = fs.readFileSync(path.join(repoPath, NAVIGATION_PATH), 'utf8');
  const navigation = JSON.parse(navigationText);
  const pages = new Map();
  const pagesFolder = path.join(repoPath, PAGES_PATH);
  for (const entry of fs.readdirSync(pagesFolder, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.md')) {
      const filePath = path.join(entry.parentPath, entry.name);
      const id = `pages/${path.relative(pagesFolder, filePath).split(path.sep).join('/').slice(0, -3)}`;
      pages.set(id, fs.readFileSync(filePath, 'utf8'));
    }
  }
  for (const id of pageIds(navigation)) {
    if (!pages.has(id)) throw new Error(`API navigation references a missing page: ${id}`);
  }
  if (!pages.has('pages/index')) {
    throw new Error('API navigation has no index page.');
  }
  return { navigation, navigationText, pages };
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

function markdownLinks(content, markdown) {
  const nodes = [];
  const visit = (node) => {
    nodes.push(node);
    for (const child of node.children || []) visit(child);
  };
  visit(markdown.parse(content));
  const definitions = new Map();
  for (const node of nodes) {
    if (node.type === 'definition' && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url);
    }
  }
  const links = [];
  for (const node of nodes) {
    if (node.type === 'link' || node.type === 'linkReference') {
      const url = node.type === 'link' ? node.url : definitions.get(node.identifier);
      if (url === undefined) continue;
      links.push({
        url,
        start: node.position.start.offset,
        end: node.position.end.offset,
        label: node.children.length
          ? content.slice(
              node.children[0].position.start.offset,
              node.children[node.children.length - 1].position.end.offset
            )
          : ''
      });
    } else if (node.type === 'html' && !node.value.startsWith('<!--')) {
      const start = node.position.start.offset;
      const fragment = content.slice(start, node.position.end.offset);
      const pattern = /<a\b[^>]*\bhref\s*=\s*(["'])([^"']*)\1[^>]*>([\s\S]*?)<\/a>/gi;
      const matches = /^<a\b[^>]*>$/i.test(fragment)
        ? [pattern.exec(content.slice(start))].filter((match) => match && match.index === 0)
        : [...fragment.matchAll(pattern)];
      for (const match of matches) {
        links.push({
          url: match[2],
          start: start + match.index,
          end: start + match.index + match[0].length,
          label: match[3]
        });
      }
    }
  }
  return links;
}

function linkedPage(id, url) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(url)) return undefined;
  const target = decodeURIComponent(url.split(/[?#]/)[0]);
  if (!target.endsWith('.md')) return undefined;
  const targetId = path.posix.join(path.posix.dirname(id), target).slice(0, -3);
  return targetId.startsWith('pages/') ? targetId : undefined;
}

function mergeSnapshots(previous, incoming, candidates, versions, markdown, publishedSnapshot = false) {
  const publications = readPublications(previous.pages.get('pages/index'));
  const previousPackages = packageNodes(previous);
  const incomingPackages = packageNodes(incoming);
  const selected = [];
  for (const [name, publication] of Object.entries(candidates)) {
    validatePublication(publication);
    if (!versions.valid(publication.version)) throw new Error(`Invalid published version for ${name}.`);
    if (!incomingPackages.has(name)) {
      throw new Error(`Published API package is missing from generated navigation: ${name}`);
    }
    const current = publications[name];
    if (current && !versions.valid(current.version)) throw new Error(`Invalid recorded version for ${name}.`);
    if (
      current &&
      current.sourceRunId === publication.sourceRunId &&
      (current.version !== publication.version ||
        (current.sourceCommit &&
          publication.sourceCommit &&
          current.sourceCommit !== publication.sourceCommit))
    ) {
      throw new Error(`Conflicting package versions for the same API input: ${name}`);
    }
    if (current) {
      const order = versions.compare(publication.version, current.version);
      // Pipeline IDs identify inputs; package versions order the published content.
      if (
        order < 0 ||
        (order === 0 &&
          (current.sourceRunId !== publication.sourceRunId || current.runId >= publication.runId))
      ) {
        continue;
      }
    }
    selected.push(name);
  }
  if (!selected.length) return previous;

  const oldIndex = indexRows(previous);
  const newIndex = indexRows(incoming);
  const pages = new Map(previous.pages);
  const promotedPages = new Set(['pages/index']);
  for (const name of selected) {
    if (previousPackages.has(name)) {
      pageIds(previousPackages.get(name)).forEach((id) => pages.delete(id));
    }
    const node = incomingPackages.get(name);
    for (const id of pageIds(node)) {
      if (!incoming.pages.has(id)) throw new Error(`Generated API page is missing: ${id}`);
      pages.set(id, incoming.pages.get(id));
      promotedPages.add(id);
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
  // Preserved packages may still link to removed pages, including through other legacy pages.
  for (const [id, content] of pages) {
    const replacements = [];
    for (const link of markdownLinks(content, markdown)) {
      const targetId = linkedPage(id, link.url);
      if (!targetId || pages.has(targetId)) continue;
      if (publishedSnapshot && incoming.pages.has(targetId)) {
        pages.set(targetId, incoming.pages.get(targetId));
      } else if (previous.pages.has(targetId)) {
        pages.set(targetId, previous.pages.get(targetId));
      } else if (promotedPages.has(id) && incoming.pages.has(targetId)) {
        replacements.push(link);
      }
    }
    let rewritten = content;
    // Do not publish an unselected package merely to satisfy a newly generated reference.
    for (const link of replacements.sort((a, b) => b.start - a.start)) {
      rewritten = rewritten.slice(0, link.start) + link.label + rewritten.slice(link.end);
    }
    if (replacements.length) {
      console.log(`${id}: rendered ${replacements.length} unselected API references without links.`);
    }
    pages.set(id, rewritten);
  }
  return {
    navigation,
    ...(isDeepStrictEqual(navigation, previous.navigation) &&
      previous.navigationText !== undefined && { navigationText: previous.navigationText }),
    pages
  };
}

function writeSnapshot(repoPath, snapshot) {
  const pagesFolder = path.join(repoPath, PAGES_PATH);
  fs.rmSync(pagesFolder, { recursive: true, force: true });
  for (const [id, content] of snapshot.pages) {
    const filePath = path.join(pagesFolder, `${id.slice(6)}.md`);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }
  fs.writeFileSync(
    path.join(repoPath, NAVIGATION_PATH),
    snapshot.navigationText ?? `${JSON.stringify(snapshot.navigation, null, 2)}\n`
  );
}

function runRush(repoPath, args, failureMessage) {
  const result = spawnSync(process.execPath, ['common/scripts/install-run-rush.js', ...args], {
    cwd: repoPath,
    stdio: 'inherit'
  });
  if (result.error) throw result.error;
  if (result.signal || result.status !== 0) throw new Error(failureMessage);
}

function loadToolchain(repoPath) {
  // Resolve the dependency from its declared owner in the pinned website toolchain.
  const corePackage = require.resolve('@rushstack/node-core-library/package.json', {
    paths: [path.join(repoPath, 'websites/api.rushstack.io')]
  });
  const sitePackage = require.resolve('@docusaurus/core/package.json', {
    paths: [path.join(repoPath, 'websites/api.rushstack.io')]
  });
  const loaderPackage = createRequire(sitePackage).resolve('@docusaurus/mdx-loader/package.json');
  const { createProcessor } = createRequire(loaderPackage)('@mdx-js/mdx');
  return {
    versions: createRequire(corePackage)('semver'),
    markdown: createProcessor({ format: 'md' })
  };
}

function updateBranch({
  repoPath,
  apiJsonFolder,
  manifestPath,
  branchName,
  runId,
  definitionId,
  commitMessage
}) {
  if (
    !Number.isSafeInteger(runId) ||
    runId <= 0 ||
    !Number.isSafeInteger(definitionId) ||
    definitionId <= 0
  ) {
    throw new Error('Positive publishing run and definition IDs are required.');
  }
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: repoPath,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit']
    }).trim();
  git('check-ref-format', '--branch', branchName);
  const manifest = readJson(manifestPath);
  if (
    !Number.isSafeInteger(manifest.sourceRunId) ||
    manifest.sourceRunId <= 0 ||
    (manifest.sourceCommit !== undefined &&
      (typeof manifest.sourceCommit !== 'string' || !/^[a-f0-9]{40}$/.test(manifest.sourceCommit))) ||
    !manifest.packages ||
    Array.isArray(manifest.packages) ||
    typeof manifest.packages !== 'object' ||
    Object.values(manifest.packages).some((version) => typeof version !== 'string' || !version)
  ) {
    throw new Error('Invalid released-packages manifest.');
  }

  const initial = readSnapshot(repoPath);
  const siteFolder = path.join(repoPath, 'websites/api.rushstack.io');
  const { versions, markdown } = loadToolchain(repoPath);
  if (Object.values(manifest.packages).some((version) => !versions.valid(version))) {
    throw new Error('The release manifest contains an invalid package version.');
  }
  const { updateApiDocs } = require(path.join(siteFolder, 'scripts/update-api-docs.js'));
  if (typeof updateApiDocs !== 'function') throw new Error('The website API generator is not ready.');
  const inputPackages = new Set(
    fs
      .readdirSync(apiJsonFolder)
      .filter((name) => name.endsWith('.api.json'))
      .map((name) => readJson(path.join(apiJsonFolder, name)).name)
  );
  const releasedPackages = Object.keys(manifest.packages);
  validateApiCoverage(
    initial,
    releasedPackages.filter((name) => !inputPackages.has(name))
  );
  let generated;
  try {
    if (inputPackages.size) {
      fs.writeFileSync(
        path.join(repoPath, NAVIGATION_PATH),
        JSON.stringify({
          ...initial.navigation,
          items: initial.navigation.items.filter(
            (node) => node.id === 'pages/index' || inputPackages.has(node.label)
          )
        })
      );
      updateApiDocs(apiJsonFolder, siteFolder);
      generated = readSnapshot(repoPath);
    } else {
      console.log('The published artifact has no API models. Preserving existing documentation.');
      generated = initial;
    }
  } finally {
    writeSnapshot(repoPath, initial);
  }
  const generatedPackages = packageNodes(generated);
  const missingApiPackages = releasedPackages.filter(
    (name) => !inputPackages.has(name) || !generatedPackages.has(name)
  );
  const candidates = Object.fromEntries(
    Object.entries(manifest.packages)
      .filter(([name]) => inputPackages.has(name) && generatedPackages.has(name))
      .map(([name, version]) => [
        name,
        {
          sourceRunId: manifest.sourceRunId,
          ...(manifest.sourceCommit && { sourceCommit: manifest.sourceCommit }),
          runId,
          definitionId,
          version
        }
      ])
  );
  Object.values(candidates).forEach(validatePublication);
  return reconcileBranch({
    repoPath,
    branchName,
    commitMessage,
    generated,
    candidates,
    versions,
    markdown,
    missingApiPackages
  });
}

function reconcileBranch({
  repoPath,
  branchName,
  commitMessage,
  generated,
  candidates,
  versions,
  markdown,
  missingApiPackages = []
}) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: repoPath,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit']
    }).trim();
  git('check-ref-format', '--branch', branchName);
  git('config', '--local', 'user.email', 'rushbot@users.noreply.github.com');
  git('config', '--local', 'user.name', 'Rushbot');
  const branchRef = `refs/heads/${branchName}`;
  const remoteHead = (ref = branchRef) => git('ls-remote', 'origin', ref).split('\t')[0];
  for (let attempt = 0; attempt < 5; attempt++) {
    git('fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    const expectedMain = git('rev-parse', 'origin/main');
    const expectedHead = remoteHead();
    if (expectedHead) git('fetch', 'origin', expectedHead);
    git('checkout', '--detach', expectedMain);
    // Rush's installation marker reuses unchanged inputs and refreshes changed dependencies.
    runRush(repoPath, ['install'], 'Installing dependencies for the reconciled API documentation failed.');
    const main = readSnapshot(repoPath);
    validateApiCoverage(main, missingApiPackages);
    let snapshot = main;
    if (expectedHead) {
      git('checkout', '--detach', expectedHead);
      const pending = readSnapshot(repoPath);
      const pendingPublications = readPublications(pending.pages.get('pages/index'));
      const publishedSnapshot = Object.keys(pendingPublications).length > 0;
      if (publishedSnapshot) {
        validateApiCoverage(pending, missingApiPackages);
      } else {
        console.log('Rebuilding the unverified legacy API branch from main.');
      }
      snapshot = mergeSnapshots(main, pending, pendingPublications, versions, markdown, publishedSnapshot);
    }
    if (generated) snapshot = mergeSnapshots(snapshot, generated, candidates, versions, markdown);
    git('checkout', '--detach', expectedMain);
    writeSnapshot(repoPath, snapshot);

    runRush(
      repoPath,
      ['build', '--to', 'api.rushstack.io', '--verbose'],
      'The reconciled API documentation build failed.'
    );

    git('add', '--', PAGES_PATH, NAVIGATION_PATH);
    git('diff', '--exit-code');
    if (git('ls-files', '--others', '--exclude-standard')) {
      throw new Error('API generation changed files outside the generated pages and navigation.');
    }
    git('commit', '--allow-empty', '-m', commitMessage);
    if (remoteHead('refs/heads/main') !== expectedMain) {
      console.log('Main advanced during the build. Reconciling and rebuilding before pushing.');
      continue;
    }
    const push = spawnSync(
      'git',
      ['push', 'origin', `HEAD:${branchRef}`, `--force-with-lease=${branchRef}:${expectedHead}`],
      { cwd: repoPath, stdio: 'inherit' }
    );
    if (push.error) throw push.error;
    if (!push.signal && push.status === 0) {
      if (remoteHead('refs/heads/main') !== expectedMain) {
        console.log('Main advanced during the push. Reconciling the successfully pushed snapshot again.');
        continue;
      }
      const diff = spawnSync(
        'git',
        ['diff', '--quiet', `--ignore-matching-lines=${IGNORE_PUBLICATIONS_PATTERN}`, expectedMain, 'HEAD'],
        { cwd: repoPath, stdio: 'inherit' }
      );
      if (diff.error) throw diff.error;
      if (diff.signal || ![0, 1].includes(diff.status))
        throw new Error('Unable to compare API documentation.');
      console.log(`##vso[task.setvariable variable=HasChanges]${diff.status === 1}`);
      return;
    }
    if (remoteHead() === expectedHead)
      throw new Error('The API branch push failed without a lease conflict.');
    console.log('The API branch changed during generation; reconciling the latest snapshot and retrying.');
  }
  throw new Error('Main or the API branch changed during all five attempts. Retry the pipeline.');
}

if (require.main === module) {
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries(
        [
          'repo-path',
          'api-json-folder',
          'manifest-path',
          'branch-name',
          'run-id',
          'definition-id',
          'commit-message'
        ].map((name) => [name, { type: 'string' }])
      ),
      'reconcile-only': { type: 'boolean', default: false }
    }
  });
  for (const [name, option] of Object.entries(values)) {
    if (typeof option === 'string' && !option) throw new Error(`Missing value for --${name}.`);
  }
  const required = values['reconcile-only']
    ? ['repo-path', 'branch-name']
    : ['repo-path', 'api-json-folder', 'manifest-path', 'branch-name', 'run-id', 'definition-id'];
  for (const name of required) {
    if (!values[name]) throw new Error(`Missing required option: --${name}.`);
  }
  const common = {
    repoPath: path.resolve(values['repo-path']),
    branchName: values['branch-name'],
    commitMessage: values['commit-message'] || 'docs: update API documentation'
  };
  if (values['reconcile-only']) {
    reconcileBranch({ ...common, ...loadToolchain(common.repoPath) });
  } else {
    updateBranch({
      ...common,
      apiJsonFolder: path.resolve(values['api-json-folder']),
      manifestPath: path.resolve(values['manifest-path']),
      runId: Number(values['run-id']),
      definitionId: Number(values['definition-id'])
    });
  }
}

module.exports = { mergeSnapshots, readPublications, updateBranch, reconcileBranch };
