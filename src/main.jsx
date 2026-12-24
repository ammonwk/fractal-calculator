import { Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import App from './ui/App.jsx';
import { watchForPeople } from './usage.js';

const Admin = lazy(() => import('./admin/Admin.jsx'));

const isAdmin = window.location.pathname === '/manage-fractals';
if (!isAdmin) watchForPeople();
createRoot(document.getElementById('root')).render(
    <Suspense fallback={null}>{isAdmin ? <Admin /> : <App />}</Suspense>,
);
