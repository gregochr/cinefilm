// The header's back button on a page inside a section.
import { screen } from '@testing-library/react';

export const backButton = (name) => screen.getByRole('button', { name: `Back to ${name}` });
