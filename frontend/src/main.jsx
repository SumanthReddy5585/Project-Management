import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'bootstrap/dist/css/bootstrap.min.css';
import './styles/app.css';
import './styles/jira.css';
import '@fontsource-variable/inter';
import './styles/premium.css';
import './styles/v2.css';
import './styles/polish.css';
import './styles/dashboard.css';
import './styles/report.css';
import './styles/shell.css';
import App from './App.jsx';

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
