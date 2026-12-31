import React from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { router } from './app/router';
import './styles/global.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode><React.Suspense fallback={null}><RouterProvider router={router} /></React.Suspense></React.StrictMode>,
);
