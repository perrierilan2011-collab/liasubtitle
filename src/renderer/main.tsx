import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/base.css';
import './styles/ui.css';
import './styles/clips.css';
import './styles/fonts.css';
import './styles/settings.css';
import './styles/redesign.css';
import './styles/studio.css';
import './styles/clean.css';

const container = document.getElementById('root');
if (!container) throw new Error('Élément racine introuvable');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
