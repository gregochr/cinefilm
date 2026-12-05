import { describe, expect, it } from 'vitest';
import { SHEET_STATE, isSheetOpen, openedFromApp, sheetTo, withoutSheet } from './searchSheet.js';

describe('the search sheet URL state', () => {
  it('is open only while the search param is 1', () => {
    expect(isSheetOpen('?search=1')).toBe(true);
    expect(isSheetOpen('?tab=a&search=1')).toBe(true);
    expect(isSheetOpen('?search=0')).toBe(false);
    expect(isSheetOpen('?search=')).toBe(false);
    expect(isSheetOpen('?q=1')).toBe(false);
    expect(isSheetOpen('')).toBe(false);
  });

  it('adds search=1 and keeps the path, the other params and the hash', () => {
    expect(sheetTo({ pathname: '/films', search: '?sort=year', hash: '#top' })).toEqual({
      pathname: '/films',
      search: '?sort=year&search=1',
      hash: '#top',
    });
    expect(sheetTo({ pathname: '/', search: '', hash: '' }).search).toBe('?search=1');
    expect(sheetTo({ pathname: '/', search: '?search=0', hash: '' }).search).toBe('?search=1');
  });

  it('drops only the search param, and leaves no question mark when nothing else is left', () => {
    expect(
      withoutSheet({ pathname: '/films', search: '?sort=year&search=1', hash: '#top' }),
    ).toEqual({ pathname: '/films', search: '?sort=year', hash: '#top' });
    expect(withoutSheet({ pathname: '/films', search: '?search=1', hash: '' }).search).toBe('');
  });

  it('tells an entry the Search tab pushed from any other', () => {
    expect(openedFromApp(SHEET_STATE)).toBe(true);
    expect(openedFromApp({ searchFrom: true })).toBe(true);
    expect(openedFromApp({ searchFrom: false })).toBe(false);
    expect(openedFromApp({ searchFrom: 'yes' })).toBe(false);
    expect(openedFromApp({})).toBe(false);
    expect(openedFromApp(null)).toBe(false);
    expect(openedFromApp(undefined)).toBe(false);
  });
});
