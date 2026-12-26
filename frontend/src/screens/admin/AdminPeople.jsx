import { useEffect, useRef, useState } from 'react';
import AdminErrorBanner from '../../components/AdminErrorBanner.jsx';
import { viewersApi } from '../../api/resources.js';
import { useAdminContext } from '../../state/adminContext.js';
import { useViewerDesk } from '../../state/viewerDesk.js';
import { useViewers } from '../../state/useViewers.js';
import { clearTriesCopy, peopleCopy as copy, signInCopy } from '../../state/viewers.js';
import AddViewer from './AddViewer.jsx';
import AdminTodoNotice from './AdminTodoNotice.jsx';
import RowConfirm from './RowConfirm.jsx';
import SectionTitle from './SectionTitle.jsx';
import SignInList from './SignInList.jsx';
import { useFallbackFocus } from './useFallbackFocus.js';
import ViewerRow, { viewerButtonId } from './ViewerRow.jsx';

/**
 * People: the owner's viewers. One write runs at a time, and one panel is open at a time. The list is read again after
 * every write. The writes, and the password one makes, are `ViewerDesk`'s: they outlive this page. Each list of
 * sign-ins reads for itself.
 */
export default function AdminPeople({ now = Date.now() }) {
  const { writes, expectPassword } = useViewerDesk();
  const { people, loading, error, reload } = useViewers(writes.done);
  const { showToast, armFocusFallback } = useAdminContext();
  const [opened, setOpened] = useState(null);
  // The newest of the other tries shown: undefined until they have been read, null when there are none.
  const [newestTry, setNewestTry] = useState();
  // False once this page is left: a write it sent may still be running.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  useFallbackFocus(people);

  // With none left there is nothing to confirm, and a failed clear has nothing to say.
  const { failure, clearFailure } = writes;
  useEffect(() => {
    if (newestTry !== null) return;
    if (failure?.action === 'clear') clearFailure();
    if (opened?.kind !== 'clear') return;
    setOpened(null);
    // The confirmation took the focused button with it.
    if (document.activeElement === document.body) {
      document.getElementById('admin-tries-title').focus();
    }
  }, [newestTry, failure, clearFailure, opened]);

  const open = (next) => {
    writes.clearFailure();
    setOpened(next);
  };

  // One write: its outcome, with a viewer who has gone told. Null when nothing was sent.
  const write = async (id, action, name, send) => {
    const outcome = await writes.run(id, action, name, send);
    if (outcome.ignored) return null;
    if (outcome.failure?.kind === 'gone') {
      armFocusFallback();
      setOpened(null);
      showToast(copy.gone);
    }
    return outcome;
  };

  // True when added; else the field a refusal is about.
  const add = async (name, accessUntil) => {
    const show = expectPassword('admin-viewer-add');
    const outcome = await write('new', 'add', name.trim(), (signal) =>
      viewersApi.create({ name, accessUntil }, { signal }),
    );
    if (!outcome?.ok) return outcome?.failure.field ?? 'name';
    setOpened(null);
    show(outcome.value);
    return true;
  };

  const newPassword = async (person) => {
    const show = expectPassword(viewerButtonId('password', person.id));
    const outcome = await write(person.id, 'password', person.name, (signal) =>
      viewersApi.newPassword(person.id, { signal }),
    );
    if (!outcome?.ok) return;
    setOpened(null);
    show(outcome.value);
  };

  const toggle = (person) =>
    write(person.id, person.disabled ? 'enable' : 'disable', person.name, (signal) =>
      viewersApi[person.disabled ? 'enable' : 'disable'](person.id, { signal }),
    );

  const until = async (person, accessUntil) => {
    const outcome = await write(person.id, 'until', person.name, (signal) =>
      viewersApi.setAccessUntil(person.id, accessUntil, { signal }),
    );
    if (outcome?.ok) setOpened(null);
  };

  const remove = async (person) => {
    const outcome = await write(person.id, 'remove', person.name, (signal) =>
      viewersApi.remove(person.id, { signal }),
    );
    // Armed before the list being read can arrive: a row that has gone takes its buttons with it.
    if (outcome?.ok || outcome?.failure.kind === 'lost') armFocusFallback();
    if (!outcome?.ok) return;
    setOpened(null);
    showToast(copy.removed(person.name));
  };

  // Before the tries are read again, which replaces their list: focus inside what goes moves to the heading. By id,
  // as this may be running for a page that has been left, with another one up.
  const keepTriesFocus = (problem) => {
    if (problem && problem.kind !== 'lost') return;
    const title = document.getElementById('admin-tries-title');
    // A lost answer leaves the confirmation where it is, so only the list goes.
    const going = problem ? document.getElementById('admin-tries-list') : title?.closest('section');
    // Focus on the page itself is this page's to move too, after a success: Safari leaves it there on a click, and
    // closing the confirmation would give it to a button that goes with the list.
    const adrift = !problem && here.current && document.activeElement === document.body;
    if (adrift || going?.contains(document.activeElement)) title.focus();
  };

  const clearTries = async () => {
    const outcome = await writes.run(
      'tries',
      'clear',
      '',
      (signal) => viewersApi.clearUnknownSignIns(newestTry, { signal }),
      keepTriesFocus,
    );
    if (!outcome.ok) return;
    setOpened(null);
    showToast(clearTriesCopy.done);
  };

  const { busy } = writes;
  // A lost answer is said above the list when its row is not there to say it: gone, or its panel closed.
  const saidInRow =
    failure &&
    people?.some((person) => person.id === failure.id) &&
    (['disable', 'enable'].includes(failure.action) ||
      (opened?.id === failure.id && opened.kind === failure.action));
  const stray =
    failure?.kind === 'lost' && !['add', 'clear'].includes(failure.action) && !saidInRow;
  const confirmingClear = Boolean(newestTry) && opened?.kind === 'clear';
  let list;
  if (people === null) {
    list = (
      <div className="admin__group-body people__body">
        <AdminTodoNotice
          label={copy.listName}
          error={error && !loading ? copy.loadError : null}
          onRetry={reload}
        />
      </div>
    );
  } else {
    list = (
      <>
        {error ? (
          <div className="admin__group-body people__body">
            <AdminErrorBanner onRetry={reload}>{copy.loadError}</AdminErrorBanner>
          </div>
        ) : null}
        {people.length === 0 ? (
          <div className="admin__group-body">
            <p className="admin__text">{copy.empty}</p>
            {/* A phone hides the lead above, so the empty page says it here. */}
            <p className="admin__text people__what">{copy.lead}</p>
          </div>
        ) : (
          <ul className="admin__row-list">
            {people.map((person) => (
              <ViewerRow
                key={person.id}
                person={person}
                now={now}
                open={opened?.id === person.id ? opened.kind : null}
                busy={busy !== null}
                action={busy?.id === person.id ? busy.action : null}
                failure={failure?.id === person.id ? failure : null}
                onOpen={(kind) => open({ id: person.id, kind })}
                onClose={() => open(null)}
                onPassword={() => newPassword(person)}
                onToggle={() => toggle(person)}
                onUntil={(accessUntil) => until(person, accessUntil)}
                onRemove={() => remove(person)}
                onGone={() => {
                  armFocusFallback();
                  showToast(copy.gone);
                  reload();
                }}
              />
            ))}
          </ul>
        )}
      </>
    );
  }

  return (
    <>
      <SectionTitle>{copy.title}</SectionTitle>
      <p className="admin__lead">{copy.lead}</p>
      <AddViewer
        busy={busy !== null}
        adding={busy?.action === 'add'}
        failure={failure?.action === 'add' && failure.message ? failure : null}
        onAdd={add}
        onEdit={writes.clearFailure}
      />
      <section className="admin__group" aria-labelledby="admin-viewers-title">
        <div className="admin__group-head">
          <h2 id="admin-viewers-title" className="admin__group-title">
            {copy.listTitle}
          </h2>
        </div>
        {stray ? (
          <div className="admin__group-body">
            <p className="admin__problem" role="alert">
              {failure.message}
            </p>
          </div>
        ) : null}
        {list}
      </section>
      <section className="admin__group" aria-labelledby="admin-tries-title">
        <div className="admin__group-head">
          <h2 id="admin-tries-title" className="admin__group-title" tabIndex={-1}>
            {signInCopy.otherTitle}
          </h2>
          {newestTry ? (
            <RowConfirm
              opener={{
                id: 'admin-tries-clear',
                className: 'people__head-action',
                label: clearTriesCopy.open,
                name: clearTriesCopy.name,
              }}
              confirmClassName="people__confirm"
              words={clearTriesCopy.words}
              open={confirmingClear}
              busy={busy !== null}
              problem={failure?.action === 'clear' ? failure.message : null}
              onOpen={() => open({ id: 'tries', kind: 'clear' })}
              onKeep={() => open(null)}
              onConfirm={clearTries}
            />
          ) : null}
        </div>
        <div className="admin__group-body people__body">
          <p className="admin__set-hint">{signInCopy.otherLead}</p>
          {failure?.action === 'clear' && failure.message && !confirmingClear ? (
            <p className="admin__problem" role="alert">
              {failure.message}
            </p>
          ) : null}
          <div id="admin-tries-list">
            <SignInList
              key={writes.triesChanged}
              name={signInCopy.otherTitle}
              onNewest={setNewestTry}
            />
          </div>
        </div>
      </section>
    </>
  );
}
