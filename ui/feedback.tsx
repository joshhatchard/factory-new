import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { FeedbackView } from './views/feedback';
import './index.css';

async function start() {
  if (import.meta.env.DEV && !window.factory) (await import('./lib/mock')).install();
  createRoot(document.getElementById('root')!).render(<StrictMode><FeedbackView /></StrictMode>);
}

start();
