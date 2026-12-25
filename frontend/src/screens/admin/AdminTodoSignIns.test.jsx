import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { applyMediaRules } from '../../test/mediaRules.js';
import AdminTodoSignIns from './AdminTodoSignIns.jsx';

const show = () =>
  render(
    <MemoryRouter>
      <AdminTodoSignIns tries={12} />
    </MemoryRouter>,
  );
const line = () =>
  screen.getByText('12 refused tries at your viewers’ names in the last 24 hours.');

describe('AdminTodoSignIns', () => {
  it('says how many tries and links to People', () => {
    show();
    expect(screen.getByRole('heading', { name: 'Refused sign-in tries' })).toBeInTheDocument();
    expect(line()).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See sign-ins →' })).toHaveAttribute(
      'href',
      '/admin/people',
    );
  });

  it('keeps the count on a phone', () => {
    const remove = applyMediaRules('(max-width: 600px)');
    try {
      show();
      expect(line()).toBeVisible();
    } finally {
      remove();
    }
  });
});
