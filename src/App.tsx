import { DEFAULT_MIC_CONFIG, DEFAULT_MIXER_STATE } from './contracts';

export default function App() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-950 p-6 text-slate-100">
      <h1 className="text-3xl font-bold tracking-tight">UkuPlay</h1>
      <p className="text-sm text-slate-400">
        Step 0 scaffold initialized — Audio Mode: {DEFAULT_MIC_CONFIG.audioMode}, Default
        Instrument: {DEFAULT_MIXER_STATE.accompanimentInstrument}
      </p>
    </main>
  );
}
