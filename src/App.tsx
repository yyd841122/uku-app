import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, Gauge, Grid, Library, PlayCircle } from 'lucide-react';
import type { PracticeSessionRecord, UkuSong } from './contracts';
import { STARTER_SONGS } from './data/starter-songs';
import {
  deleteCustomSong,
  getCustomSongs,
  getPracticeSessions,
  getSongMasteryMap,
  saveCustomSong,
  type SongMasterySummary,
} from './storage/practice-db';
import { SongsPage } from './pages/SongsPage';
import { PlayAlongPage } from './pages/PlayAlongPage';
import { StatsPage } from './pages/StatsPage';
import { TunerPage } from './pages/TunerPage';
import { ChordsPage } from './pages/ChordsPage';

type NavTab = 'songs' | 'play' | 'stats' | 'tuner' | 'chords';

const NAV_ITEMS: readonly { id: NavTab; label: string; icon: typeof Library }[] = [
  { id: 'songs', label: '选歌成谱', icon: Library },
  { id: 'play', label: '流水跟弹', icon: PlayCircle },
  { id: 'stats', label: '练习统计', icon: BarChart3 },
  { id: 'tuner', label: '调音器', icon: Gauge },
  { id: 'chords', label: '和弦库', icon: Grid },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('songs');
  const [customSongs, setCustomSongs] = useState<UkuSong[]>([]);
  const [selectedSong, setSelectedSong] = useState<UkuSong | null>(
    () => STARTER_SONGS[0] ?? null
  );
  const [sessions, setSessions] = useState<PracticeSessionRecord[]>([]);
  const [masteryMap, setMasteryMap] = useState<Record<string, SongMasterySummary>>({});
  const [switchChordPair, setSwitchChordPair] = useState<readonly string[] | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());

  const refreshPersistence = useCallback(async () => {
    const [savedSongs, savedSessions, mastery] = await Promise.all([
      getCustomSongs(),
      getPracticeSessions(),
      getSongMasteryMap(),
    ]);
    setCustomSongs(savedSongs);
    setSessions(savedSessions);
    setMasteryMap(mastery);
  }, []);

  useEffect(() => {
    void refreshPersistence();
  }, [refreshPersistence]);

  const allSongs = useMemo(
    () => [...customSongs, ...STARTER_SONGS],
    [customSongs]
  );

  // If no song selected yet and songs become available, pick first
  useEffect(() => {
    if (!selectedSong && allSongs.length > 0) {
      setSelectedSong(allSongs[0]);
    }
  }, [selectedSong, allSongs]);

  const handleSelectSong = (song: UkuSong) => {
    setSelectedSong(song);
    setActiveTab('play');
  };

  const handleImportCustomSong = async (song: UkuSong) => {
    await saveCustomSong(song);
    await refreshPersistence();
  };

  const handleUpdateSong = useCallback(
    (updatedSong: UkuSong) => {
      // Optimistically update selectedSong synchronously so rapid edits never compute from stale state
      setSelectedSong(updatedSong);
      const next = saveQueueRef.current.then(async () => {
        await saveCustomSong(updatedSong);
        await refreshPersistence();
      });
      saveQueueRef.current = next.catch(() => {});
      return next;
    },
    [refreshPersistence]
  );

  const handleDeleteCustomSong = async (songId: string) => {
    await deleteCustomSong(songId);
    if (selectedSong?.id === songId) {
      setSelectedSong(STARTER_SONGS[0] ?? null);
    }
    await refreshPersistence();
  };

  const handlePracticeChordSwitch = (fromSymbol: string, toSymbol: string) => {
    setSwitchChordPair([fromSymbol, toSymbol]);
    setActiveTab('chords');
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
          <button
            type="button"
            onClick={() => setActiveTab('songs')}
            className="flex items-center gap-2.5 text-left"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400 to-orange-500 text-base font-black text-slate-950 shadow-md shadow-amber-500/20">
              U
            </span>
            <div>
              <div className="text-base font-extrabold tracking-tight text-slate-50">
                UkuPlay
              </div>
              <div className="text-[11px] text-slate-400">尤克里里智能跟弹教练</div>
            </div>
          </button>

          {/* Desktop Navigation Tabs */}
          <nav className="hidden items-center gap-1 md:flex" aria-label="主导航">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-semibold transition ${
                    active
                      ? 'bg-amber-500 text-slate-950 shadow-sm shadow-amber-500/30'
                      : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-24 pt-5 md:pb-10">
        {activeTab === 'songs' && (
          <SongsPage
            songs={allSongs}
            masteryMap={masteryMap}
            onSelectSong={handleSelectSong}
            onImportCustomSong={handleImportCustomSong}
            onDeleteCustomSong={handleDeleteCustomSong}
          />
        )}

        {activeTab === 'play' && (
          <PlayAlongPage
            song={selectedSong}
            onGoToSongs={() => setActiveTab('songs')}
            onSessionSaved={refreshPersistence}
            onSongUpdated={handleUpdateSong}
            onPracticeChordSwitch={handlePracticeChordSwitch}
          />
        )}

        {activeTab === 'stats' && (
          <StatsPage
            sessions={sessions}
            masteryMap={masteryMap}
            onDataRestored={refreshPersistence}
          />
        )}

        {activeTab === 'tuner' && <TunerPage />}

        {activeTab === 'chords' && (
          <ChordsPage
            initialSwitchChords={switchChordPair}
            onClearInitialSwitch={() => setSwitchChordPair(null)}
          />
        )}
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav
        className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-800 bg-slate-950/95 px-2 py-1.5 backdrop-blur-md md:hidden"
        aria-label="移动端底部导航"
      >
        <div className="grid grid-cols-5 gap-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex flex-col items-center justify-center rounded-xl py-1.5 text-[11px] font-semibold transition ${
                  active ? 'text-amber-400' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-5 w-5" />
                <span className="mt-0.5">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
