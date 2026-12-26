import { readFileSync } from 'node:fs';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { loadFilterFills } from '../test/filterFill.js';
import { FilterSelect, Picker, Segmented, Switch } from './Controls.jsx';

describe('Switch', () => {
  it('is a labelled switch reflecting its state and reporting the new value', async () => {
    const onChange = vi.fn();
    render(<Switch label="Dim the lights" checked={false} onChange={onChange} />);
    const toggle = screen.getByRole('switch', { name: 'Dim the lights' });
    expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('keeps a focus ring in forced colours', () => {
    const css = readFileSync('src/styles/base.css', 'utf8');
    expect(css).toMatch(
      /\.switch input:focus-visible \+ \.switch__track \{[^}]*outline: 2px solid transparent/,
    );
  });

  it('can be toggled from the keyboard', async () => {
    const onChange = vi.fn();
    render(<Switch label="Dim the lights" checked onChange={onChange} />);
    await userEvent.tab();
    expect(screen.getByRole('switch')).toHaveFocus();
    await userEvent.keyboard(' ');
    expect(onChange).toHaveBeenCalledWith(false);
  });
});

describe('Segmented', () => {
  const options = [
    { value: 'a', label: 'Alpha' },
    { value: 'b', label: 'Beta' },
  ];

  it('brings a filter button wholly into view when it takes focus', async () => {
    const scrolled = vi.fn();
    // jsdom has no scrollIntoView of its own.
    Element.prototype.scrollIntoView = function scrollIntoView(how) {
      scrolled(this.textContent, how);
    };
    try {
      render(<Segmented label="Sort" options={options} value="b" onChange={() => {}} />);
      await userEvent.tab();
      await userEvent.tab();
      expect(scrolled.mock.calls).toEqual([
        ['Alpha', { block: 'nearest', inline: 'nearest' }],
        ['Beta', { block: 'nearest', inline: 'nearest' }],
      ]);
    } finally {
      delete Element.prototype.scrollIntoView;
    }
  });

  it('keeps every filter button at a 44px touch target with the real stylesheet', () => {
    const style = document.createElement('style');
    style.textContent = readFileSync('src/styles/base.css', 'utf8');
    document.head.appendChild(style);
    try {
      render(<Segmented label="Sort" options={options} value="b" onChange={() => {}} />);
      screen.getAllByRole('button').forEach((button) => {
        expect(getComputedStyle(button).minHeight).toBe('44px');
        expect(getComputedStyle(button).minWidth).toBe('44px');
      });
    } finally {
      style.remove();
    }
  });

  it('is a named group of toggle buttons with aria-pressed on the current value', () => {
    render(<Segmented label="Sort" options={options} value="b" onChange={() => {}} />);
    const group = screen.getByRole('group', { name: 'Sort' });
    expect(within(group).getByRole('button', { name: 'Alpha' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(within(group).getByRole('button', { name: 'Beta' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('can keep its name for assistive technology only', () => {
    render(<Segmented label="Show" hideLabel options={options} value="a" onChange={() => {}} />);
    expect(screen.getByRole('group', { name: 'Show' })).toBeInTheDocument();
    expect(screen.getByText('Show')).toHaveClass('sr-only');
  });

  it('reports the chosen value', async () => {
    const onChange = vi.fn();
    render(<Segmented label="Sort" options={options} value="b" onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: 'Alpha' }));
    expect(onChange).toHaveBeenCalledWith('a');
  });
});

describe('FilterSelect', () => {
  const options = [
    { value: '', label: 'All' },
    { value: 'x', label: 'Ex' },
  ];
  const draw = (props) =>
    render(
      <FilterSelect
        label="Genre"
        text="Genre"
        value=""
        onChange={() => {}}
        options={options}
        {...props}
      />,
    );

  it('is a labelled native select that reports the chosen value', async () => {
    const onChange = vi.fn();
    draw({ onChange });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Genre' }), 'Ex');
    expect(onChange).toHaveBeenCalledWith('x');
  });

  it('shows its words once to the eye and leaves the announcing to the select', () => {
    draw({ text: 'Genre: Ex', value: 'x', icon: <svg data-testid="icon" /> });
    const face = screen.getByTestId('filter-face');
    expect(face).toHaveTextContent('Genre: Ex');
    expect(face).toHaveAttribute('aria-hidden', 'true');
    expect(within(face).getByTestId('icon')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Genre' })).toHaveDisplayValue('Ex');
  });

  it('takes keyboard focus and comes wholly into view', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      draw();
      await userEvent.tab();
      expect(screen.getByRole('combobox', { name: 'Genre' })).toHaveFocus();
      expect(scrolled.mock.calls).toEqual([[{ block: 'nearest', inline: 'nearest' }]]);
    } finally {
      delete Element.prototype.scrollIntoView;
    }
  });

  it('is filled white only when on, with the real stylesheet', () => {
    const fills = loadFilterFills();
    try {
      const { unmount } = draw();
      expect(fills.filled(screen.getByTestId('filter-face'))).toBe(false);
      unmount();
      draw({ on: true, value: 'x', text: 'Genre: Ex' });
      expect(fills.filled(screen.getByTestId('filter-face'))).toBe(true);
    } finally {
      fills.remove();
    }
  });

  it('is a 44px target, ringed on keyboard focus', () => {
    const style = document.createElement('style');
    style.textContent = readFileSync('src/styles/base.css', 'utf8');
    document.head.appendChild(style);
    try {
      draw();
      expect(getComputedStyle(screen.getByTestId('filter-face')).minHeight).toBe('44px');
      expect(getComputedStyle(screen.getByTestId('filter-face')).minWidth).toBe('44px');
      const rules = Array.from(style.sheet.cssRules).map((r) => r.cssText);
      expect(rules.join('\n')).toMatch(
        /\.fselect__select:focus-visible \+ \.fselect__face \{[^}]*--cf-focus-ring/,
      );
      // Forced colours drop shadows: the ring is then this outline.
      expect(rules.join('\n')).toMatch(
        /\.fselect__select:focus-visible \+ \.fselect__face \{[^}]*outline: 2px solid transparent/,
      );
    } finally {
      style.remove();
    }
  });
});

describe('Picker', () => {
  const options = [
    { value: '', label: 'All' },
    { value: 'x', label: 'Ex' },
    { value: 'y', label: 'Why', disabled: true },
  ];

  it('is a labelled select that reports the chosen value', async () => {
    const onChange = vi.fn();
    render(<Picker label="Genre" value="" onChange={onChange} options={options} />);
    await userEvent.selectOptions(screen.getByLabelText('Genre'), 'Ex');
    expect(onChange).toHaveBeenCalledWith('x');
  });

  it('disables unavailable options', () => {
    render(<Picker label="Genre" value="" onChange={() => {}} options={options} />);
    expect(screen.getByRole('option', { name: 'Why' })).toBeDisabled();
  });

  it('shows extra content under the select', () => {
    render(
      <Picker label="Genre" value="" onChange={() => {}} options={options}>
        <a href="/more">More</a>
      </Picker>,
    );
    expect(screen.getByRole('link', { name: 'More' })).toBeInTheDocument();
  });

  it('renders the inert state as a labelled group instead of a select', () => {
    render(
      <Picker label="Subtitles" inertText="None for this film">
        <a href="/admin">Find subtitles in Admin</a>
      </Picker>,
    );
    expect(screen.getByRole('group', { name: 'Subtitles' })).toHaveTextContent(
      'None for this film',
    );
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Find subtitles in Admin' })).toBeInTheDocument();
  });

  it('draws its own arrow with room for it, and none on a field with nothing to choose', () => {
    const style = document.createElement('style');
    style.textContent = readFileSync('src/styles/base.css', 'utf8');
    document.head.appendChild(style);
    try {
      const { unmount } = render(
        <Picker label="Genre" value="" onChange={() => {}} options={options} />,
      );
      expect(screen.getByTestId('select-chevron')).toHaveAttribute('aria-hidden', 'true');
      const select = screen.getByRole('combobox', { name: 'Genre' });
      expect(getComputedStyle(select).appearance).toBe('none');
      expect(getComputedStyle(select).paddingRight).toBe('40px');
      unmount();
      render(<Picker label="Subtitles" inertText="None for this film" />);
      expect(screen.queryByTestId('select-chevron')).not.toBeInTheDocument();
    } finally {
      style.remove();
    }
  });
});
