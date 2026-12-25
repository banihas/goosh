import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { initCore } from './lib/core';
import './styles/tokens.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/pages.css';
import './styles/reader.css';
import './styles/parity.css';
import './styles/notes.css';
import './styles/search.css';
import './styles/formats.css';
import './styles/retrieve.css';
import './styles/cloudKnowledge.css';
import './styles/publish.css';
import './styles/workspaces.css';
import './styles/collab.css';
import './styles/rooms.css';

const container = document.getElementById('root');
if (!container) throw new Error('Root container missing');
createRoot(container).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);

// Lazy WASM warm-up: never blocks first render; adapter falls back to TS until
// resolved (or permanently if the wasm asset is unavailable).
void initCore();
