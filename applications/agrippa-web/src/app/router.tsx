import { lazy } from 'react';
import { createBrowserRouter } from 'react-router';
import { Login } from '../features/auth/Login';

const Workspace = lazy(async () => {
  const { Workspace } = await import('./Workspace');
  return { default: Workspace };
});

export const router = createBrowserRouter([
  { path: '/', Component: Workspace },
  { path: '/login', Component: Login },
  { path: '/signed-out', Component: Login },
  { path: '/:section', Component: Workspace },
]);
