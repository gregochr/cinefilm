import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SettingsIcon } from './icons.jsx';

describe('the icons', () => {
  it('is 18px and decorative unless it is given a size', () => {
    render(<SettingsIcon data-testid="icon" />);
    const icon = screen.getByTestId('icon');
    expect(icon).toHaveAttribute('width', '18');
    expect(icon).toHaveAttribute('height', '18');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
  });

  it('takes its size from the size prop', () => {
    render(<SettingsIcon data-testid="icon" size={20} />);
    expect(screen.getByTestId('icon')).toHaveAttribute('width', '20');
    expect(screen.getByTestId('icon')).toHaveAttribute('height', '20');
  });
});
