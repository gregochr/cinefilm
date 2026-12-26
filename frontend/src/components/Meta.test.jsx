import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import Meta from './Meta.jsx';

const text = () => screen.getByTestId('meta').textContent;
const items = () => screen.queryAllByTestId('meta-part').map((item) => item.textContent);

describe('Meta', () => {
  it('reads as its parts with one space between them, each in an item of its own', () => {
    render(<Meta parts={['2017', 'Denis Villeneuve', '2h 44m']} />);
    expect(text()).toBe('2017 Denis Villeneuve 2h 44m');
    expect(items()).toEqual(['2017', 'Denis Villeneuve', '2h 44m']);
  });

  it('leaves out empty, null and missing parts without leaving a gap', () => {
    render(<Meta parts={['', '2017', null, undefined, false, '2h 44m', '']} />);
    expect(text()).toBe('2017 2h 44m');
    expect(items()).toEqual(['2017', '2h 44m']);
  });

  it('keeps a zero, which is a value', () => {
    render(<Meta parts={[0, 'films']} />);
    expect(items()).toEqual(['0', 'films']);
  });

  it('draws an empty row when there is nothing to say', () => {
    render(<Meta parts={[null, '']} />);
    expect(text()).toBe('');
    expect(items()).toEqual([]);
  });
});
