// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { PnpmLockfileEditor } from '../PnpmLockfileEditor';

describe(PnpmLockfileEditor.name, () => {
  it('changes only the selected peer scalar, preserving comments and unrelated resolutions', async () => {
    const contents: string = [
      "lockfileVersion: '9.0'",
      '',
      'packages:',
      "  '@scope/plugin@file:../plugin(with-parentheses)':",
      '    peerDependencies:',
      "      '@scope/tool': '^1.0.0' # keep this comment",
      '    resolution: {directory: ../plugin(with-parentheses), type: directory}',
      '  external@1.2.3:',
      '    resolution: {integrity: sha512-unchanged}',
      '',
      'snapshots:',
      '  external@1.2.3: {}',
      ''
    ].join('\n');
    const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(contents);

    editor.updateScalar(
      ['packages', '@scope/plugin@file:../plugin(with-parentheses)', 'peerDependencies', '@scope/tool'],
      '^1.0.1'
    );

    expect(editor.serialize()).toBe(contents.replace("'^1.0.0'", "'^1.0.1'"));
  });

  it('preserves flow mappings and CRLF newlines when updating an importer', async () => {
    const contents: string =
      "lockfileVersion: '9.0'\r\nimporters:\r\n  ../consumer:\r\n" +
      "    dependencies:\r\n      provider: {specifier: 'workspace:^1.0.0', version: link:../provider}\r\n";
    const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(contents);

    editor.updateScalar(
      ['importers', '../consumer', 'dependencies', 'provider', 'specifier'],
      'workspace:^1.0.1'
    );

    expect(editor.serialize()).toBe(contents.replace('workspace:^1.0.0', 'workspace:^1.0.1'));
  });

  it.each(['file:../new,build.tgz', 'file:../new[build].tgz', 'file:../new{build}.tgz'])(
    'quotes flow-sensitive replacements for unquoted scalars: %s',
    async (value: string) => {
      const contents: string =
        "lockfileVersion: '9.0'\nimporters:\n  ../consumer:\n" +
        '    dependencies:\n      provider: {specifier: file:../old.tgz, version: link:../provider} # keep\n';
      const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(contents);

      editor.updateScalar(['importers', '../consumer', 'dependencies', 'provider', 'specifier'], value);

      expect(editor.serialize()).toBe(contents.replace('file:../old.tgz', `'${value}'`));
    }
  );

  it('preserves an initial BOM when updating a scalar', async () => {
    const contents: string =
      "\uFEFFlockfileVersion: '9.0'\npackages:\n  local:\n    peerDependencies: {tool: '^1.0.0'}\n";
    const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(contents);

    editor.updateScalar(['packages', 'local', 'peerDependencies', 'tool'], '^1.0.1');

    expect(editor.serialize()).toBe(contents.replace("'^1.0.0'", "'^1.0.1'"));
  });

  it.each(['|-', '>-'])('rejects editing block-style scalars with header %s', async (header: string) => {
    const contents: string =
      "lockfileVersion: '9.0'\npackages:\n  local:\n    peerDependencies:\n" +
      `      tool: ${header} # keep this comment\n        ^1.0.0\n`;
    const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(contents);

    expect(() => editor.updateScalar(['packages', 'local', 'peerDependencies', 'tool'], '^1.0.1')).toThrow(
      'Cannot safely edit a block-style lockfile scalar'
    );
    expect(editor.serialize()).toBe(contents);
  });

  it('rejects shared anchors rather than changing another dependency through an alias', async () => {
    const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(
      "lockfileVersion: '9.0'\npackages:\n  local:\n    peerDependencies: &peers {tool: ^1.0.0}\n" +
        '  external:\n    peerDependencies: *peers\n'
    );

    expect(() => editor.updateScalar(['packages', 'local', 'peerDependencies', 'tool'], '^1.0.1')).toThrow(
      'Cannot safely edit'
    );
  });

  it('rejects anchored mappings preceded by YAML comments', async () => {
    const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(
      "lockfileVersion: '9.0'\npackages:\n  local:\n" +
        '    peerDependencies: # preserve the shared mapping\n' +
        '      &peers {tool: ^1.0.0}\n  external:\n    peerDependencies: *peers\n'
    );

    expect(() => editor.updateScalar(['packages', 'local', 'peerDependencies', 'tool'], '^1.0.1')).toThrow(
      'Cannot safely edit'
    );
  });

  it('removes a pending scalar edit when the original value is requested again', async () => {
    const contents: string =
      "lockfileVersion: '9.0'\npackages:\n  local:\n    peerDependencies: {tool: '^1.0.0'}\n";
    const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(contents);
    const field: string[] = ['packages', 'local', 'peerDependencies', 'tool'];

    editor.updateScalar(field, '^1.0.1');
    editor.updateScalar(field, '^1.0.0');

    expect(editor.serialize()).toBe(contents);
  });

  it('preserves leading scalar comments and CRLF newlines', async () => {
    const contents: string =
      "lockfileVersion: '9.0'\r\npackages:\r\n  local:\r\n    peerDependencies:\r\n" +
      "      tool: # keep this comment\r\n        '^1.0.0'\r\n";
    const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(contents);

    editor.updateScalar(['packages', 'local', 'peerDependencies', 'tool'], '^1.0.1');

    expect(editor.serialize()).toBe(contents.replace("'^1.0.0'", "'^1.0.1'"));
  });

  it('rejects changes outside the selected scalar edits', async () => {
    const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(
      "lockfileVersion: '9.0'\npackages:\n  external@1.2.3: {version: 1.2.3}\n"
    );
    editor.data.packages!['external@1.2.3'].version = '1.2.4';

    expect(() => editor.serialize()).toThrow('unrelated changes');
  });
});
