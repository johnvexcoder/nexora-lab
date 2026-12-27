import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { reloadAfterUpdate } from '@/lib/pages';
import { startApp } from '@/lib/push';
import { initTheme } from '@/store/theme';
import './index.css';

initTheme();
startApp();
reloadAfterUpdate();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
