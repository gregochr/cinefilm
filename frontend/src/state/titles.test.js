import { describe, expect, it } from 'vitest';
import { captionParts, labelTitle } from './titles.js';

describe('captionParts', () => {
  it('is the title and the year, as separate parts', () => {
    expect(captionParts('Heat', 1995)).toEqual(['Heat', 1995]);
  });

  it('is the title alone when the year is unknown', () => {
    expect(captionParts('Heat', null)).toEqual(['Heat']);
    expect(captionParts('Heat', undefined)).toEqual(['Heat']);
  });
});

describe('labelTitle', () => {
  it('joins title and year with a comma', () => {
    expect(labelTitle('Heat', 1995)).toBe('Heat, 1995');
  });

  it('is just the title when the year is unknown', () => {
    expect(labelTitle('Heat', null)).toBe('Heat');
  });
});
