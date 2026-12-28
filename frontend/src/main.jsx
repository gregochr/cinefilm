import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import '@fontsource-variable/archivo/standard.css'; // both axes: weight and width
import './styles/tokens.css';
import './styles/base.css';
import './styles/browse.css';
import './styles/detail.css';
import './styles/player.css';
import './styles/playerFold.css';
import './styles/bookFold.css';
import './styles/search.css';
import './styles/editeditions.css';
import './styles/subtitles.css';
import './styles/christmas.css';
import './styles/bookSheets.css';
import App from './App.jsx';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
