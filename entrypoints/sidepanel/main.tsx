import React from 'react';
import ReactDOM from 'react-dom/client';
import '@/assets/tailwind.css';
import { startTheme } from '@/lib/theme';
import App from './App';

startTheme();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
