import { afterEach, expect, it, vi } from 'vitest';
import { JsonLogger } from '../logger.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

it('writes one JSON object per line to standard error', () => {
  const warn = vi.spyOn(console, 'warn').mockReturnValue();
  const error = vi.spyOn(console, 'error').mockReturnValue();

  new JsonLogger().warn('slow', { ms: 12 });
  new JsonLogger().error('broken');

  expect(warn).toHaveBeenCalledExactlyOnceWith('{"level":"warn","message":"slow","ms":12}');
  expect(error).toHaveBeenCalledExactlyOnceWith('{"level":"error","message":"broken"}');
});
