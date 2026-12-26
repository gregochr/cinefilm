import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import RowText from './AdminRowText.jsx';
import { metaOf, metaRows } from '../../test/meta.js';

describe('RowText', () => {
  it('shows the title and its muted year as two items, and the line', () => {
    render(<RowText row={{ title: 'Heat', year: 1995 }} line={['OpenSubtitles has 2 files']} />);

    expect(metaRows()).toEqual([['Heat', '1995'], ['OpenSubtitles has 2 files']]);
    expect(screen.getByText('1995')).toHaveClass('admin__todo-year');
  });

  it('shows no year for a film without one', () => {
    render(<RowText row={{ title: 'Heat', year: null }} line={['x']} />);

    expect(metaRows()).toEqual([['Heat'], ['x']]);
  });

  it('gives the title the id it is asked for, so a button can be described by it', () => {
    render(<RowText row={{ title: 'Heat', year: 1995 }} line={['x']} titleId="t-1" />);

    expect(screen.getByText(metaOf('Heat', '1995'))).toHaveAttribute('id', 't-1');
  });
});
