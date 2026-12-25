import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import AdminTodoSignIns from './AdminTodoSignIns.jsx';

describe('AdminTodoSignIns', () => {
  it('says how many tries and links to People', () => {
    render(
      <MemoryRouter>
        <AdminTodoSignIns tries={12} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: 'Refused sign-in tries' })).toBeInTheDocument();
    expect(
      screen.getByText('12 refused tries at your viewers’ names in the last 24 hours.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See sign-ins →' })).toHaveAttribute(
      'href',
      '/admin/people',
    );
  });
});
