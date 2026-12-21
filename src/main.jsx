import './startup-marks.js';
import { markStartup } from './startup-marks.js';
import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/app.css';
import './components/ui/ui-primitives.css';
import App from './App.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';

markStartup('mainModuleBody');
ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
markStartup('rootRenderCalled');
