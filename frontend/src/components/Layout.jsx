import { useCallback, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { bareOnPhone } from '../state/adminRoutes.js';
import { useIsOwner } from '../state/identity.js';
import { isSheetOpen } from '../state/searchSheet.js';
import Header from './Header.jsx';
import { HeroHeaderContext } from './heroHeader.js';
import SearchSheet from './SearchSheet.jsx';
import TabBar from './TabBar.jsx';
import { useSearchIndexLifecycle } from './useSearchIndexLifecycle.js';
import { useSlashFocus } from './useSlashFocus.js';

export default function Layout() {
  const { search, pathname } = useLocation();
  useSlashFocus();
  // How many pages on screen have a hero: the header lies over the artwork while there is one.
  const [heroes, setHeroes] = useState(0);
  const addHero = useCallback(() => {
    setHeroes((count) => count + 1);
    return () => setHeroes((count) => count - 1);
  }, []);
  // Only the owner's Admin pages drop the phone tab bar: anyone else needs it to leave.
  const bare = useIsOwner() && bareOnPhone(pathname);
  // Warm the shared search index so it is ready (and revalidating) before anything renders it.
  useSearchIndexLifecycle();
  return (
    <div
      className={`app${bare ? ' app--bare-phone' : ''}${heroes > 0 ? ' app--hero' : ''}`}
      data-testid="app"
    >
      <Header />
      <main className="page">
        <HeroHeaderContext.Provider value={addHero}>
          <Outlet />
        </HeroHeaderContext.Provider>
      </main>
      <TabBar />
      {isSheetOpen(search) ? <SearchSheet /> : null}
    </div>
  );
}
