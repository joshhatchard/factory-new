import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import './index.css';

async function start() {
  // A fake Factory, so the windows can be reviewed in a browser. Never built in.
  if (import.meta.env.DEV && !window.factory) (await import('./lib/mock')).install();
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
}

start();
