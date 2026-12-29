import React from 'react';
import { render } from '@testing-library/react';
import { Input } from './input';

test('Input renders with label', () => {
  const { getByLabelText } = render(<Input aria-label="Name" />);
  expect(getByLabelText('Name')).toBeTruthy();
});
