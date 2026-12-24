import { renderHook } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import {
  OWNER,
  RoleContext,
  VIEWER,
  changeIdentity,
  identityEpoch,
  readIdentity,
  useIsOwner,
  useRole,
} from './identity.js';

const under = (role) => ({
  wrapper: ({ children }) => createElement(RoleContext.Provider, { value: role }, children),
});

describe('readIdentity', () => {
  it('takes the name and the owner role from the answer', () => {
    expect(readIdentity({ name: 'owner', role: 'OWNER' })).toEqual({ name: 'owner', role: OWNER });
  });

  it.each([undefined, null, '', 'owner', 'ADMIN', 'VIEWER'])(
    'counts a role of %s as a viewer',
    (role) => {
      expect(readIdentity({ role }).role).toBe(VIEWER);
    },
  );

  it('has an empty name when the answer has none, or there is no answer', () => {
    expect(readIdentity({ name: 7 }).name).toBe('');
    expect(readIdentity(null)).toEqual({ name: '', role: VIEWER });
  });
});

describe('who is the owner', () => {
  it('is nobody outside a provider', () => {
    expect(renderHook(() => useIsOwner()).result.current).toBe(false);
    expect(renderHook(() => useRole()).result.current).toBeNull();
  });

  it('is only the owner role', () => {
    expect(renderHook(() => useIsOwner(), under(OWNER)).result.current).toBe(true);
    expect(renderHook(() => useIsOwner(), under(VIEWER)).result.current).toBe(false);
  });
});

describe('identityEpoch', () => {
  it('goes up by one with each change of person', () => {
    const before = identityEpoch();
    changeIdentity();
    expect(identityEpoch()).toBe(before + 1);
  });
});
