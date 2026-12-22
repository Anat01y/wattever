import '@fontsource-variable/figtree';
import 'uplot/dist/uPlot.min.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { CrashGuard } from './Crash';
import { languageReady } from './i18n';
import { enableOffline } from './offline';

await languageReady;
createRoot(document.getElementById('root')!).render(<StrictMode><CrashGuard><App /></CrashGuard></StrictMode>);
void enableOffline();
