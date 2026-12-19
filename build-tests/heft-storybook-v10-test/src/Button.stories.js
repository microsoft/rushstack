import { createElement } from 'react';

export default {
  title: 'Example/Button'
};

export const Primary = {
  render: () => createElement('button', { type: 'button' }, 'Storybook 10')
};
