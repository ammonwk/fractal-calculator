import { Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import App from './ui/App.jsx';

const Admin = lazy(() => import('./admin/Admin.jsx'));

const isAdmin = window.location.pathname === '/manage-fractals';
createRoot(document.getElementById('root')).render(
    <Suspense fallback={null}>{isAdmin ? <Admin /> : <App />}</Suspense>,
);
