// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { RuleTester } from '@typescript-eslint/rule-tester';

import { getRuleTesterWithoutProject } from './ruleTester';
import { noReactPropsDestructuringRule } from '../no-react-props-destructuring';

const ruleTester: RuleTester = getRuleTesterWithoutProject();

ruleTester.run('no-react-props-destructuring', noReactPropsDestructuringRule, {
  valid: [
    {
      code: 'function Panel(props: IProps) { const { title } = props; return <h1>{title}</h1>; }',
      filename: 'example.tsx'
    },
    { code: 'const Panel = (props: IProps) => <h1>{props.title}</h1>;', filename: 'example.tsx' },
    { code: 'test("page", async ({ page }) => {});' },
    { code: 'items.map(({ value }) => value);' },
    { code: 'function convert({ value }: IProps): string { return value; }' },
    {
      code: 'function Factory({ value }: IOptions) { return () => <h1>{value}</h1>; }',
      filename: 'example.tsx'
    },
    { code: 'function helper({ value }: IProps) { return <h1>{value}</h1>; }', filename: 'example.tsx' },
    { code: 'function count({ length }: IProps) { return length; }' },
    { code: 'type FC<T> = (props: T) => string; const Format: FC<IProps> = ({ value }) => String(value);' },
    { code: 'function Panel({ value }: IProps): Other.ReactElement { return value; }' },
    {
      code: 'import type { JSX } from "other"; function Panel({ value }: IProps): JSX.Element { return value; }'
    },
    {
      code: 'const memo = (fn: Function) => fn; memo(({ value }) => <h1>{value}</h1>);',
      filename: 'example.tsx'
    },
    {
      code: 'import { memo } from "react"; function f(memo: Function) { return memo(({ value }) => <h1>{value}</h1>); }',
      filename: 'example.tsx'
    }
  ],
  invalid: [
    {
      code: 'function Panel({ title }: IProps) { return <h1>{title}</h1>; }',
      filename: 'example.tsx',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'const Panel = ({ title }: IProps) => <>{title}</>;',
      filename: 'example.tsx',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'const Panel = ({ title }: IProps = defaults) => <h1>{title}</h1>;',
      filename: 'example.tsx',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'export default ({ title }: IProps) => <h1>{title}</h1>;',
      filename: 'example.tsx',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'import React from "react"; export default React.memo(({ title }: IProps) => <h1>{title}</h1>);',
      filename: 'example.tsx',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'import * as R from "react"; R.forwardRef(({ title }: IProps, ref) => <h1 ref={ref}>{title}</h1>);',
      filename: 'example.tsx',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'import { memo as remember } from "react"; remember(({ title }: IProps) => <h1>{title}</h1>);',
      filename: 'example.tsx',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'import type { FC as Component } from "react"; const Panel: Component<IProps> = ({ title }) => render(title);',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'import type * as R from "react"; const Panel: R.FunctionComponent<IProps> = ({ title }) => render(title);',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'import type { ReactElement as Element } from "react"; function Panel({ title }: IProps): Element | null { return render(title); }',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'function Panel({ title }: IProps): React.ReactElement { return render(title); }',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'function Panel({ title }: IProps): JSX.Element { return render(title); }',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'import type { JSX as Elements } from "react"; function Panel({ title }: IProps): Elements.Element { return render(title); }',
      errors: [{ messageId: 'props-in-body' }]
    },
    {
      code: 'import type * as R from "react"; function Panel({ title }: IProps): R.JSX.Element | null { return render(title); }',
      errors: [{ messageId: 'props-in-body' }]
    }
  ]
});
