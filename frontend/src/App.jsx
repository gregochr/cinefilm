import { useEffect, useState } from 'react';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import Layout from './components/Layout.jsx';
import NavHistoryProvider from './components/NavHistoryProvider.jsx';
import PostureAttribute from './components/PostureAttribute.jsx';
import ScrollMemory from './components/ScrollMemory.jsx';
import SignInCard from './components/SignInCard.jsx';
import { SkeletonBlock } from './components/Skeleton.jsx';
import { FrameMark } from './components/Wordmark.jsx';
import AdminLayout from './screens/Admin.jsx';
import AdminLibrary from './screens/admin/AdminLibrary.jsx';
import AdminChristmas from './screens/admin/AdminChristmas.jsx';
import AdminLibraryFiles from './screens/admin/AdminLibraryFiles.jsx';
import AdminEndCredits from './screens/admin/AdminEndCredits.jsx';
import AdminJourneys from './screens/admin/AdminJourneys.jsx';
import { CREDITS_PATH, FILE_LISTS, JOURNEYS_PATH } from './state/adminRoutes.js';
import AdminPeople from './screens/admin/AdminPeople.jsx';
import ViewerDesk from './screens/admin/ViewerDesk.jsx';
import AdminPlayback from './screens/admin/AdminPlayback.jsx';
import AdminSettings from './screens/admin/AdminSettings.jsx';
import AdminSubtitles from './screens/admin/AdminSubtitles.jsx';
import AdminTodo from './screens/admin/AdminTodo.jsx';
import Collection from './screens/Collection.jsx';
import FilmDetail from './screens/FilmDetail.jsx';
import Home from './screens/Home.jsx';
import Library from './screens/Library.jsx';
import LibraryCollections from './screens/LibraryCollections.jsx';
import LibraryFilms from './screens/LibraryFilms.jsx';
import Person from './screens/Person.jsx';
import Player from './screens/Player.jsx';
import { useResourceCacheLifecycle } from './components/useResourceCacheLifecycle.js';
import { useSessionLifecycle } from './components/useSessionLifecycle.js';
import { OWNER, RoleContext, useRole } from './state/identity.js';
import { useSession } from './state/useSession.js';

function NotFound() {
  return (
    <div className="state">
      <FrameMark width={48} />
      <h1 className="state__title">Nothing here</h1>
      <p className="state__text">That page isn&rsquo;t in the library.</p>
    </div>
  );
}

/** Admin is the owner's. Anyone else gets the ordinary "Nothing here", and no Admin screen mounts or asks. */
function OwnerOnly({ children }) {
  const role = useRole();
  if (role === null) {
    return (
      <div role="status" aria-label="Loading">
        <SkeletonBlock style={{ height: 120 }} />
      </div>
    );
  }
  return role === OWNER ? children : <NotFound />;
}

/**
 * True from a sign-in by a different person until the app is back on Home. The routes are not rendered meanwhile,
 * so nothing mounted for the person before is shown again, and their page is not opened for the new one.
 */
function useLeavingForHome(person) {
  const [arrived, setArrived] = useState(person);
  const leaving = arrived !== person;
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (!leaving) return;
    if (pathname !== '/' || search) navigate('/', { replace: true });
    else setArrived(person);
  }, [leaving, pathname, search, person, navigate]);
  return leaving;
}

/**
 * Routes plus the session-expired card. The card is an overlay: the current route (and a
 * playing video) stay mounted underneath, so signing in returns exactly where you were. Someone else signing in
 * starts from Home instead.
 */
export default function App({ initialIdentity }) {
  const session = useSession(initialIdentity);
  useResourceCacheLifecycle();
  useSessionLifecycle(session);
  const leaving = useLeavingForHome(session.person);
  const routes = (
    <Routes>
      <Route path="/films/:id/play" element={<Player />} />
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="library" element={<Library />}>
          <Route index element={<LibraryFilms />} />
          <Route path="collections" element={<LibraryCollections />} />
        </Route>
        <Route path="films/:id" element={<FilmDetail />} />
        <Route path="people/:id" element={<Person />} />
        <Route path="collections/:id" element={<Collection />} />
        <Route
          path="admin"
          element={
            <OwnerOnly>
              <AdminLayout />
            </OwnerOnly>
          }
        >
          <Route index element={<AdminTodo />} />
          <Route path="subtitles" element={<AdminSubtitles />} />
          <Route path="library" element={<AdminLibrary />} />
          {FILE_LISTS.map((list) => (
            <Route
              key={list.kind}
              path={list.path.replace('/admin/', '')}
              element={<AdminLibraryFiles list={list} />}
            />
          ))}
          <Route path={CREDITS_PATH.replace('/admin/', '')} element={<AdminEndCredits />} />
          <Route path="christmas" element={<AdminChristmas />} />
          <Route path="playback" element={<AdminPlayback />} />
          <Route path={JOURNEYS_PATH.replace('/admin/', '')} element={<AdminJourneys />} />
          <Route path="people" element={<AdminPeople />} />
          <Route path="settings" element={<AdminSettings />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
  return (
    <RoleContext.Provider value={session.role}>
      {/* First, and outside Layout so that the player has it too. */}
      <PostureAttribute />
      <NavHistoryProvider person={session.person}>
        <ScrollMemory session={session}>
          {leaving ? null : <ViewerDesk>{routes}</ViewerDesk>}
        </ScrollMemory>
      </NavHistoryProvider>
      {session.expired ? (
        <SignInCard
          reason={session.reason}
          error={session.error}
          submitting={session.submitting}
          onSignIn={session.signIn}
        />
      ) : null}
    </RoleContext.Provider>
  );
}
