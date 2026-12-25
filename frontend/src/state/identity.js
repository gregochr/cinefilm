// Who is signed in, and what that lets them see. No JSX and no DOM: an Apple TV or native client reads the same.
import { createContext, useContext } from 'react';

export const OWNER = 'OWNER';
export const VIEWER = 'VIEWER';

/** The name and role of a session answer. Deny by default: a missing or unknown role is a viewer. */
export function readIdentity(answer) {
  return {
    name: typeof answer?.name === 'string' ? answer.name : '',
    role: answer?.role === OWNER ? OWNER : VIEWER,
  };
}

/** The signed-in role, or null while the server has not said. Outside a provider nobody is the owner. */
export const RoleContext = createContext(null);

export const useRole = () => useContext(RoleContext);

export const useIsOwner = () => useContext(RoleContext) === OWNER;

let epoch = 0;

/**
 * Goes up each time a different person signs in without a reload. What was mounted for the person before notes the
 * number it started with, and writes nothing once it has moved: the cookie is somebody else's by then.
 */
export const identityEpoch = () => epoch;

export function changeIdentity() {
  epoch += 1;
}
