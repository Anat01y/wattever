import '@fontsource-variable/figtree';
import 'uplot/dist/uPlot.min.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { enableOffline } from './offline';

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
void enableOffline();
