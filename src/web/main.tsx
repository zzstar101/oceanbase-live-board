import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { FarewellPage } from './pages/FarewellPage.tsx';

const root = (import.meta.hot?.data.root as ReturnType<typeof createRoot> | undefined) ?? createRoot(document.getElementById('root')!);
if (import.meta.hot) import.meta.hot.data.root = root;

root.render(
  <StrictMode>
    <FarewellPage />
  </StrictMode>,
);
