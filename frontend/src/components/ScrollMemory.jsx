import { Component } from 'react';
import { ScrollContext } from '../state/scrollContext.js';
import { useScrollMemory } from './useScrollMemory.js';

/**
 * Calls `onLeave` when `entry` changes, while the old page is still in the document: after it, the browser has pulled
 * the position back to fit a shorter page. Only a class can run code between a render and its DOM changes.
 */
class BeforeLeaving extends Component {
  getSnapshotBeforeUpdate(previous) {
    if (previous.entry !== this.props.entry) this.props.onLeave();
    return null;
  }

  // React requires it beside getSnapshotBeforeUpdate.
  componentDidUpdate() {}

  render() {
    return null;
  }
}

/** Keeps the scroll position of each history entry and puts it back (the rules are in `state/scrollMemory.js`). */
export default function ScrollMemory({ session, children }) {
  const { entry, beforeLeave, restored } = useScrollMemory(session.name, session.role);
  return (
    <ScrollContext.Provider value={restored}>
      <BeforeLeaving entry={entry} onLeave={beforeLeave} />
      {children}
    </ScrollContext.Provider>
  );
}
