import React from 'react';
import ReactDOM from 'react-dom/client';
import '@/assets/tailwind.css';
import { startTheme } from '@/lib/theme';
import { repairNames } from '@/lib/db';
import App from './App';

startTheme();
void repairNames().catch(() => undefined);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
