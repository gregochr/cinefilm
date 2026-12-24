import { Outlet, useLocation } from 'react-router-dom';
import { bareOnPhone } from '../state/adminRoutes.js';
import { useIsOwner } from '../state/identity.js';
import { isSheetOpen } from '../state/searchSheet.js';
import Header from './Header.jsx';
import SearchSheet from './SearchSheet.jsx';
import TabBar from './TabBar.jsx';
import { useSearchIndexLifecycle } from './useSearchIndexLifecycle.js';
import { useSlashFocus } from './useSlashFocus.js';

export default function Layout() {
  const { search, pathname } = useLocation();
  useSlashFocus();
  // Only the owner gets Admin's own bare phone layout: anyone else needs the header and tab bar to leave.
  const bare = useIsOwner() && bareOnPhone(pathname);
  // Warm the shared search index so it is ready (and revalidating) before anything renders it.
  useSearchIndexLifecycle();
  return (
    <div className={`app${bare ? ' app--bare-phone' : ''}`} data-testid="app">
      <Header />
      <main className="page">
        <Outlet />
      </main>
      <TabBar />
      {isSheetOpen(search) ? <SearchSheet /> : null}
    </div>
  );
}
