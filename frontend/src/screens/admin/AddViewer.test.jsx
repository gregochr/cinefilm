import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import AddViewer from './AddViewer.jsx';

process.env.TZ = 'Europe/London';
// The end of 3 January 2027 there.
const END = '2027-01-03T23:59:59.999Z';

const show = (props) => {
  const onAdd = vi.fn(async () => true);
  const onEdit = vi.fn();
  const view = render(<AddViewer onAdd={onAdd} onEdit={onEdit} {...props} />);
  return { onAdd, onEdit, view };
};
const name = () => screen.getByRole('textbox', { name: 'Name' });
const until = () => screen.getByLabelText('Access ends (optional)');
const add = () => screen.getByRole('button', { name: /^Add/ });

describe('AddViewer', () => {
  it('sends the name with no end, and clears once the viewer is made', async () => {
    const { onAdd, onEdit } = show();
    await userEvent.type(name(), 'Robin');
    await userEvent.click(add());

    expect(onAdd).toHaveBeenCalledWith('Robin', null);
    expect(onEdit).toHaveBeenCalled();
    expect(name()).toHaveValue('');
  });

  it('sends a chosen date as the end of that day, and keeps what was typed on a failure', async () => {
    const onAdd = vi.fn(async () => 'name');
    show({ onAdd });
    await userEvent.type(name(), 'Robin');
    await userEvent.type(until(), '2027-01-03');
    await userEvent.click(add());

    expect(onAdd).toHaveBeenCalledWith('Robin', END);
    expect(name()).toHaveValue('Robin');
    expect(name()).toHaveFocus();
  });

  it('shows the server’s words at the name field', () => {
    show({ failure: { message: 'That name is taken' } });
    expect(screen.getByRole('alert')).toHaveTextContent('That name is taken');
    expect(name()).toHaveAccessibleDescription('That name is taken');
    expect(name()).toBeInvalid();
    expect(until()).toBeValid();
  });

  it('shows a refused date at the date field and focuses it', async () => {
    const { view, onEdit } = show();
    const onAdd = vi.fn(async () => 'until');
    view.rerender(
      <AddViewer
        failure={{ field: 'until', message: 'Choose today or a later date.' }}
        onAdd={onAdd}
        onEdit={onEdit}
      />,
    );
    expect(until()).toBeInvalid();
    expect(until()).toHaveAccessibleDescription(/Choose today or a later date/);
    expect(name()).toBeValid();

    await userEvent.click(add());
    expect(until()).toHaveFocus();
  });

  it('refuses a half-typed date rather than making a viewer with no end', async () => {
    const { onAdd } = show({ failure: { message: 'That name is taken' } });
    await userEvent.type(name(), 'Robin');
    Object.defineProperty(until(), 'validity', { value: { badInput: true }, configurable: true });
    await userEvent.click(add());

    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Finish the date, or clear it.');
    expect(until()).toBeInvalid();
    expect(until()).toHaveFocus();
  });

  it('does nothing while a write runs', async () => {
    const { onAdd } = show({ busy: true, adding: true });
    expect(add()).toHaveTextContent('Adding…');
    expect(add()).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(add());
    expect(onAdd).not.toHaveBeenCalled();
  });
});
