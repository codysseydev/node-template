import { expect, it } from 'vitest';
import { describeError } from '../describe-error.ts';

it('gives the stack of an error and of its cause, without other properties', () => {
  const cause = Object.assign(new Error('refused'), { password: 's3cret' });
  const text = describeError(new Error('no connection', { cause }));

  expect(text).toMatch(/^Error: no connection\n[\s\S]*\nCaused by: Error: refused\n/);
  expect(text).not.toContain('s3cret');
});

it('stops at a cause it has seen', () => {
  const error = new Error('loop');
  error.cause = error;
  expect(describeError(error)).toBe(error.stack);
});

it('describes a thrown value that is not an error', () => {
  expect(describeError('text')).toBe('text');
  expect(describeError(null)).toBe('null');
  expect(describeError({ token: 's3cret' })).toBe('A non-Error object was thrown');
});
