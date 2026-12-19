import { createRequire } from 'node:module';
import { dirname } from 'node:path';

const require = createRequire(import.meta.url);

export default {
  stories: ['../lib/**/*.stories.js'],
  framework: dirname(require.resolve('@storybook/react-webpack5/package.json')),
  typescript: { reactDocgen: false }
};
