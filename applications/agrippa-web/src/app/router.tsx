import { createBrowserRouter } from 'react-router';
import { Workspace } from './Workspace';

export const router = createBrowserRouter([
  { path: '/', Component: Workspace },
  { path: '/:section', Component: Workspace },
]);
