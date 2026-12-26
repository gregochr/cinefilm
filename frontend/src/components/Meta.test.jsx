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

  it('can be another element, keeping the row class, a class of its own and other attributes', () => {
    render(<Meta as="span" className="library__count" role="status" parts={['3 films']} />);
    const row = screen.getByRole('status');
    expect(row.tagName).toBe('SPAN');
    expect(row).toHaveClass('mrow', 'library__count');
  });

  it('takes a test id of its own in place of the usual one', () => {
    render(<Meta data-testid="search-meta" parts={['2011']} />);
    expect(screen.getByTestId('search-meta')).toHaveTextContent('2011');
    expect(screen.queryByTestId('meta')).not.toBeInTheDocument();
  });
});
