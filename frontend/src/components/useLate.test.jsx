import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useLate } from './useLate.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const start = () =>
  renderHook(({ active }) => useLate(active, 400), { initialProps: { active: true } });
const pass = (ms) => act(() => vi.advanceTimersByTime(ms));

it('turns true only after the delay', () => {
  const { result } = start();
  pass(399);
  expect(result.current).toBe(false);
  pass(1);
  expect(result.current).toBe(true);
});

it('turns false at once when it stops, and waits the whole delay again', () => {
  const { result, rerender } = start();
  pass(400);
  rerender({ active: false });
  expect(result.current).toBe(false);
  rerender({ active: true });
  expect(result.current).toBe(false);
  pass(399);
  expect(result.current).toBe(false);
  pass(1);
  expect(result.current).toBe(true);
});

it('forgets a short stall', () => {
  const { result, rerender } = start();
  pass(300);
  rerender({ active: false });
  pass(1000);
  rerender({ active: true });
  pass(100);
  expect(result.current).toBe(false);
});
