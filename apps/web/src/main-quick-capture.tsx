import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QuickCaptureStandalone } from './components/QuickCapture';
import './styles/tokens.css';
import './styles/base.css';
import './styles/parity.css';
import './styles/interop.css';

const container = document.getElementById('root');
if (!container) throw new Error('Root container missing');
createRoot(container).render(
  <StrictMode>
    <QuickCaptureStandalone />
  </StrictMode>,
);
