#!/usr/bin/env node

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

const { loadProjects } = require('./publish-cohort');

function git(repoPath, ...args) {
  return childProcess.execFileSync('git', args, {
    cwd: repoPath,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe']
  });
}

function requireValue(options, name) {
  const value = options[name];
  if (!value) throw new Error(`Missing required option: --${name}`);
  return value;
}

function requireSha(value) {
  if (!/^[0-9a-f]{40}$/i.test(value)) throw new Error(`Expected a full Git commit SHA: ${value}`);
  return value.toLowerCase();
}

function getChangedFiles(repoPath) {
  return Array.from(
    new Set(
      [
        git(repoPath, 'diff', '--name-only', '-z', 'HEAD'),
        git(repoPath, 'ls-files', '--others', '--exclude-standard', '-z')
      ]
        .join('\0')
        .split('\0')
        .filter(Boolean)
    )
  );
}

function getReleasePaths(repoPath) {
  const projects = loadProjects(repoPath);
  const paths = new Set(['common/config/rush/version-policies.json']);
  const subspaces = new Set();
  for (const project of projects.values()) {
    for (const filename of ['package.json', 'CHANGELOG.json', 'CHANGELOG.md']) {
      paths.add(path.posix.join(project.path.replace(/\\/g, '/'), filename));
    }
    subspaces.add(project.subspaceName || 'default');
  }
  for (const folder of [
    'common/config/rush',
    ...Array.from(subspaces, (name) => `common/config/subspaces/${name}`)
  ]) {
    paths.add(`${folder}/pnpm-lock.yaml`);
    paths.add(`${folder}/repo-state.json`);
  }
  return paths;
}

function isReleasePath(filePath, releasePaths) {
  return (
    releasePaths.has(filePath) ||
    (filePath.startsWith('common/changes/') && filePath.endsWith('.json'))
  );
}

function commitVersionBumps(repoPath, options) {
  const sourceSha = requireSha(requireValue(options, 'source-commit'));
  git(repoPath, 'merge-base', '--is-ancestor', sourceSha, 'HEAD');
  const releasePaths = getReleasePaths(repoPath);
  const changed = getChangedFiles(repoPath);
  const unexpected = changed.filter((filePath) => !isReleasePath(filePath, releasePaths));
  if (unexpected.length > 0) {
    throw new Error(`Refusing to commit unexpected release changes:\n${unexpected.join('\n')}`);
  }
  if (changed.length > 0) {
    git(repoPath, '--literal-pathspecs', 'add', '--', ...changed);
    const runUrl = process.env.BUILD_BUILDID
      ? `${process.env.SYSTEM_COLLECTIONURI}${process.env.SYSTEM_TEAMPROJECT}/_build/results?buildId=${process.env.BUILD_BUILDID}`
      : undefined;
    const message = [
      'Applying package version bumps',
      ...(runUrl ? ['', `Pipeline Run: ${runUrl}`, `Run ID: ${process.env.BUILD_BUILDID}`] : [])
    ].join('\n');
    git(repoPath, 'commit', '--message', message);
    console.log(`Committed ${changed.length} release file(s).`);
  }
  const commitSha = git(repoPath, 'rev-parse', 'HEAD').trim();
  const cumulativeChanges = git(repoPath, 'diff', '--name-only', '-z', sourceSha, commitSha)
    .split('\0')
    .filter(Boolean);
  if (cumulativeChanges.some((filePath) => !isReleasePath(filePath, releasePaths))) {
    throw new Error('The prepared release contains source changes outside its version bump.');
  }
  console.log(`##vso[task.setvariable variable=HasChanges]${cumulativeChanges.length > 0}`);
  console.log(`##vso[task.setvariable variable=ReleaseCommitSha]${commitSha}`);
}

function verifyReleaseTree(repoPath, options) {
  const expected = requireSha(requireValue(options, 'commit-sha'));
  const actual = git(repoPath, 'rev-parse', 'HEAD').trim();
  if (actual !== expected) {
    throw new Error(`The release commit changed after finalization: expected ${expected}, found ${actual}.`);
  }
  const changed = getChangedFiles(repoPath);
  for (const filePath of changed) {
    if (!options['allow-packaging'] || filePath !== 'libraries/rush-lib/package.json') {
      throw new Error(`The finalized release tree was modified: ${filePath}`);
    }
    const expectedPackage = JSON.parse(git(repoPath, 'show', `${expected}:${filePath}`));
    delete expectedPackage.publishOnlyDependencies;
    for (const plugin of ['amazon-s3', 'azure-storage', 'http']) {
      expectedPackage.dependencies[`@rushstack/rush-${plugin}-build-cache-plugin`] = expectedPackage.version;
    }
    const actualPackage = JSON.parse(fs.readFileSync(path.join(repoPath, filePath), 'utf8'));
    assert.deepEqual(actualPackage, expectedPackage, 'Unexpected rush-lib packaging transformation.');
  }
  console.log(`Verified release commit ${expected}.`);
}

function recordArtifactMetadata(repoPath, options) {
  const releaseCommitSha = requireSha(requireValue(options, 'commit-sha'));
  verifyReleaseTree(repoPath, { ...options, 'allow-packaging': true });
  const sourceCommitSha = requireSha(requireValue(options, 'source-commit'));
  const pipelineRunId = requireValue(options, 'pipeline-run-id');
  const pipelineDefinitionId = requireValue(options, 'pipeline-definition-id');
  const pipelineProject = requireValue(options, 'pipeline-project');
  const metadata = {
    schemaVersion: 1,
    pipelineRunId,
    pipelineDefinitionId,
    pipelineProject,
    pipelineRunNumber: process.env.BUILD_BUILDNUMBER,
    commitHash: sourceCommitSha,
    sourceCommitSha,
    releaseCommitSha,
    commitBranch: process.env.BUILD_SOURCEBRANCH,
    timestamp: new Date().toISOString(),
    pipelineUrl: `${process.env.SYSTEM_COLLECTIONURI || ''}${pipelineProject}/_build/results?buildId=${pipelineRunId}`
  };
  const filePath = path.resolve(requireValue(options, 'metadata-path'));
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(metadata, null, 2)}\n`);
  console.log(`Recorded artifact metadata for release commit ${releaseCommitSha}.`);
}

function verifyArtifactMetadata(options) {
  const metadata = JSON.parse(fs.readFileSync(requireValue(options, 'metadata-path'), 'utf8'));
  const expected = {
    releaseCommitSha: requireSha(requireValue(options, 'commit-sha')),
    pipelineRunId: requireValue(options, 'pipeline-run-id'),
    pipelineDefinitionId: requireValue(options, 'pipeline-definition-id'),
    pipelineProject: requireValue(options, 'pipeline-project')
  };
  if (metadata.schemaVersion !== 1) throw new Error('Unsupported or missing release artifact metadata.');
  for (const [name, value] of Object.entries(expected)) {
    if (String(metadata[name]) !== value) {
      throw new Error(`Release artifact ${name} mismatch: expected ${value}, found ${metadata[name]}.`);
    }
  }
  console.log(`Verified artifact identity for ${expected.releaseCommitSha}.`);
}

function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      'repo-path': { type: 'string' },
      'source-commit': { type: 'string' },
      'commit-sha': { type: 'string' },
      'metadata-path': { type: 'string' },
      'pipeline-run-id': { type: 'string' },
      'pipeline-definition-id': { type: 'string' },
      'pipeline-project': { type: 'string' },
      'allow-packaging': { type: 'boolean', default: false }
    }
  });
  if (positionals.length !== 1) throw new Error('Expected exactly one release command.');
  const repoPath = path.resolve(values['repo-path'] || process.cwd());
  switch (positionals[0]) {
    case 'commit-version-bumps':
      commitVersionBumps(repoPath, values);
      break;
    case 'verify-release-tree':
      verifyReleaseTree(repoPath, values);
      break;
    case 'record-artifact-metadata':
      recordArtifactMetadata(repoPath, values);
      break;
    case 'verify-artifact-metadata':
      verifyArtifactMetadata(values);
      break;
    default:
      throw new Error(`Unsupported release command: ${positionals[0]}`);
  }
}

main();
