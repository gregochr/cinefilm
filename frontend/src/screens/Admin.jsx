import { useEffect, useLayoutEffect, useRef } from 'react';
import { Navigate, NavLink, Outlet, useLocation } from 'react-router-dom';
import EditEditions from '../components/EditEditions.jsx';
import FixMatchPanel from '../components/FixMatchPanel.jsx';
import SubtitlePicker from '../components/SubtitlePicker.jsx';
import Toast from '../components/Toast.jsx';
import { useDocumentVisible } from '../components/useDocumentVisible.js';
import { AdminContext, useAdminContext } from '../state/adminContext.js';
import { railCounts } from '../state/adminSummaryFormat.js';
import { ADMIN_SECTIONS, OLD_SCAN_HASH, SCAN_ROUTE, normalisePath } from '../state/adminRoutes.js';
import { useAdminShell } from '../state/useAdminShell.js';

/**
 * On a phone the sections are one row scrolling sideways: brings the current one into it. Only the row's own scroll is
 * moved, never the page's (`scrollIntoView` would move both, and the page's position is `ScrollMemory`'s).
 */
function showCurrentTab(row) {
  const current = row.querySelector('[aria-current="page"]');
  if (!current) return;
  const inset = parseFloat(getComputedStyle(row).paddingLeft) || 0;
  const frame = row.getBoundingClientRect();
  const tab = current.getBoundingClientRect();
  const before = tab.left - (frame.left + inset);
  const after = tab.right - (frame.right - inset);
  if (before < 0) row.scrollLeft += before;
  else if (after > 0) row.scrollLeft += after;
}

/** The rail on desktop, the name over a row of section tabs below 1000px: one `nav`, restyled by CSS. */
function AdminNav() {
  const { adminSummary } = useAdminContext();
  // No counts until a summary has been read; a later failed read leaves the last good ones on screen.
  const counts = railCounts(adminSummary.summary);
  const nav = useRef(null);
  const { pathname } = useLocation();
  // The counts widen the tabs when they arrive, which can push the current one out again.
  const badges = Object.values(counts)
    .map((count) => count.badge)
    .join();
  useLayoutEffect(() => showCurrentTab(nav.current), [pathname, badges]);
  return (
    <div className="admin__rail">
      <p className="admin__name">Admin</p>
      <nav ref={nav} className="admin__nav" aria-label="Admin sections">
        {ADMIN_SECTIONS.map((section) => (
          <NavLink
            key={section.key}
            to={section.to}
            end={section.end}
            className="admin__link-nav"
            aria-label={counts[section.key]?.label}
          >
            {section.label}
            {counts[section.key] ? (
              <span className="admin__nav-count">{counts[section.key].badge}</span>
            ) : null}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

function AdminShell() {
  const visible = useDocumentVisible();
  const { pathname } = useLocation();
  const shell = useAdminShell(visible, pathname);
  const { fixing, editing, picking, toast } = shell;

  // The dialog hands focus back to its opener itself (useDialog) when it unmounts, if the opener is still there.
  // The match is saved whatever the dialog is doing, so the lists are read again at once. The row it opened from goes,
  // and focus must not be left on the body, but the fallback is armed only once the dialog is gone: armed during the
  // fade it would be spent on a heading behind the still-open dialog.
  const fallbackDue = useRef(false);
  const applied = (result, stale) => {
    if (stale) shell.armFocusFallback();
    else fallbackDue.current = true;
    shell.markChanged();
  };
  // Once it is gone: arm the fallback for a re-read still to come, and, when the row went during the fade, settle focus
  // now (the re-read that would have used the fallback has already happened).
  const checkFocus = useRef(false);
  const { takeFocusFallback } = shell.value;
  const closeFixMatch = () => {
    if (fallbackDue.current) {
      shell.armFocusFallback();
      checkFocus.current = true;
    }
    fallbackDue.current = false;
    shell.closeFixMatch();
  };
  useEffect(() => {
    if (fixing) return;
    // Gone by any road (Cancel, an apply, a change of section): a due fallback belongs to that dialog only.
    fallbackDue.current = false;
    if (!checkFocus.current) return;
    checkFocus.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) {
      document.getElementById('admin-section-title')?.focus();
      takeFocusFallback();
    }
  }, [fixing, takeFocusFallback]);
  // A saved arrangement settles the row it was opened from, so the lists are read again. Same focus rule as Fix match
  // (mirrored here, not shared: the two read differently). EditEditions reports a save that lands during its fade-out
  // as stale too, so "still mounted" is read from the open `editing` through a ref: a due fallback is armed only once
  // the dialog is gone, and one that lands after it is gone is armed at once.
  const editingRef = useRef(editing);
  // A latest-value mirror, read only from async callbacks (as `openPicker.current` in useAdminShell.js).
  editingRef.current = editing;
  // The id of the film whose save landed while a dialog for that film was open (null when none). The effect below
  // drops it as soon as the open dialog is not that film's, so at close it is null or the closing film's.
  const editFallbackDue = useRef(null);
  const editCheckFocus = useRef(false);
  const edited = (result, stale) => {
    if (!stale) {
      shell.closeEditEditions();
      shell.armFocusFallback();
      toast.show('Editions saved');
    } else if (editingRef.current?.film.id === result.filmId) {
      editFallbackDue.current = result.filmId;
    } else {
      shell.armFocusFallback();
    }
    shell.markChanged();
  };
  const closeEditEditions = () => {
    if (editFallbackDue.current !== null) {
      shell.armFocusFallback();
      editCheckFocus.current = true;
    }
    editFallbackDue.current = null;
    // React may not have rendered yet when a held save lands: it must see the dialog as gone and arm at once.
    editingRef.current = null;
    shell.closeEditEditions();
  };
  useEffect(() => {
    // Gone by any road (Cancel, a save, a change of section) or replaced by another film's dialog: a due fallback
    // belongs to that dialog only.
    if (editFallbackDue.current !== editing?.film.id) editFallbackDue.current = null;
    if (editing) return;
    if (!editCheckFocus.current) return;
    editCheckFocus.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) {
      document.getElementById('admin-section-title')?.focus();
      takeFocusFallback();
    }
  }, [editing, takeFocusFallback]);

  return (
    <AdminContext.Provider value={shell.value}>
      <div className="admin">
        <AdminNav />
        <div className="admin__main">
          <Outlet />
          {fixing ? (
            <FixMatchPanel
              key={fixing.item.filmId}
              item={fixing.item}
              opener={fixing.opener}
              onApplied={applied}
              onClose={closeFixMatch}
            />
          ) : null}
          {picking ? (
            <SubtitlePicker
              key={`${picking.editionId}:${picking.kind}`}
              film={picking.film}
              editionId={picking.editionId}
              editionName={picking.editionName}
              kind={picking.kind}
              opener={picking.opener}
              onClose={shell.closeSubtitlePicker}
              onPicked={() => shell.pickerDone(picking)}
            />
          ) : null}
          {editing ? (
            <EditEditions
              key={editing.film.id}
              film={editing.film}
              opener={editing.opener}
              onClose={closeEditEditions}
              onSaved={edited}
            />
          ) : null}
        </div>
      </div>
      <Toast message={toast.message} />
    </AdminContext.Provider>
  );
}

/**
 * The Admin frame: a rail (desktop) or tabs (narrower) of the sections, around whichever section the address
 * names. The old `/admin#library-scan` address redirects before any section mounts, so To do never fetches.
 */
export default function AdminLayout() {
  const { pathname, hash } = useLocation();
  if (hash === OLD_SCAN_HASH && normalisePath(pathname) === '/admin') {
    return <Navigate replace to={SCAN_ROUTE} />;
  }
  return <AdminShell />;
}
