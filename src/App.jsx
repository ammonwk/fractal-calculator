import React, { Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import FractalLoader from './components/FractalLoader';
import ManagementPage from './components/FractalManagement/ManagementPage';
import './App.css';

const DeepZoomExperiment = lazy(() => import('./components/Experiment/DeepZoomExperiment'));

function App() {
  return (
    <Router>
      <Routes>
        <Route path="/" element={<FractalLoader />} />
        <Route path="/share/:id" element={<FractalLoader />} />
        <Route path="/manage-fractals" element={<ManagementPage />} />
        <Route path="/experiment" element={<Suspense fallback={null}><DeepZoomExperiment /></Suspense>} />
        <Route path="*" element={<FractalLoader />} />
      </Routes>
    </Router>
  );
}

export default App;