import '@thyron/ui/styles.css';
import './app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';

// Everything the page shows comes from /config.json and the feed it names; nothing is compiled in.
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
