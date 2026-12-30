/// <reference types="vite/client" />
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { StaffPortal } from './components/Staff';

// Installable home-screen app (iPad: Share → Add to Home Screen). Service workers need HTTPS
// (or localhost); over plain HTTP the app still works, it just isn't cached for quick launch.
if (import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Service worker not registered:', err));
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {new URLSearchParams(location.search).has('staff') ? <StaffPortal /> : <App />}
  </StrictMode>
);
