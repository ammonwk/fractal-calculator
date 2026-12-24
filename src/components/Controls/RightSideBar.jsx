import React, { useEffect, useRef, useState } from 'react';
import { FiShare2, FiHome, FiZoomIn, FiZoomOut, FiDownload, FiMaximize, FiMinimize } from 'react-icons/fi';
import { BsInfinity } from 'react-icons/bs';
import RandomFractalButton from './RandomFractalButton';

const IconButton = ({ onClick, onMouseDown, title, children, isActive }) => (
    <button
        onClick={onClick}
        onMouseDown={onMouseDown}
        aria-label={title}
        aria-pressed={isActive}
        className={`p-2 rounded-lg transition-all duration-200
                   ${isActive
                ? 'bg-blue-500 text-white shadow-lg'
                : 'text-gray-400 hover:text-white hover:bg-gray-700'}`}
        title={title}
    >
        {children}
    </button>
);

const HOLD_DELAY = 220;          // ms before a press becomes a hold
const HOLD_RATE = 1.6;           // octaves per second
const DIVE_RATE = 1;
const DIVE_RATES = [0.15, 4];

function RightSideBar({ onShare, onCapture, onResetView, onZoom, onDive, diving, onLoadFractal }) {
    const [isFullscreen, setIsFullscreen] = useState(false);
    const hold = useRef({ timer: 0, active: false });
    const rate = useRef(DIVE_RATE);

    // A press zooms a step; holding keeps going until let go.
    const press = (direction) => (e) => {
        e.preventDefault();
        hold.current.active = false;
        clearTimeout(hold.current.timer);
        hold.current.timer = setTimeout(() => { hold.current.active = true; onDive(direction * HOLD_RATE, true); }, HOLD_DELAY);
    };
    const click = (direction) => () => {
        clearTimeout(hold.current.timer);
        if (hold.current.active) { hold.current.active = false; return; }
        onDive(0);
        onZoom(direction * 0.8);
    };

    useEffect(() => {
        const release = () => { clearTimeout(hold.current.timer); if (hold.current.active) onDive(0); };
        window.addEventListener('mouseup', release);
        window.addEventListener('blur', release);
        return () => { window.removeEventListener('mouseup', release); window.removeEventListener('blur', release); };
    }, [onDive]);

    // While diving, scrolling sets the pace instead of zooming.
    useEffect(() => {
        if (!diving) return undefined;
        const handleWheel = (e) => {
            e.preventDefault();
            e.stopPropagation();
            rate.current = Math.min(DIVE_RATES[1], Math.max(DIVE_RATES[0], rate.current * 2 ** (-e.deltaY / 500)));
            onDive(rate.current);
        };
        window.addEventListener('wheel', handleWheel, { passive: false, capture: true });
        return () => window.removeEventListener('wheel', handleWheel, { capture: true });
    }, [diving, onDive]);

    const toggleDive = () => {
        rate.current = DIVE_RATE;
        onDive(diving ? 0 : DIVE_RATE);
    };

    const handleScreenshot = async () => {
        const image = await onCapture();
        if (!image) return;

        // An AI names the picture; a thumbnail is plenty for that. Without a name it still downloads.
        let name = 'Fractal';
        try {
            const bitmap = await createImageBitmap(image), scale = Math.min(1, 640 / bitmap.width);
            const small = document.createElement('canvas');
            small.width = Math.round(bitmap.width * scale);
            small.height = Math.round(bitmap.height * scale);
            small.getContext('2d').drawImage(bitmap, 0, 0, small.width, small.height);
            const response = await fetch('/api/getFractalName', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ imageData: small.toDataURL('image/png') }),
            });
            if (response.ok) name = (await response.json()).name || name;
        } catch (err) {
            console.error('Could not name the screenshot:', err);
        }

        const link = document.createElement('a');
        link.download = `${name}.png`;
        link.href = URL.createObjectURL(image);
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    };

    const toggleFullscreen = () => {
        if (!document.fullscreenElement) {
            document.documentElement.requestFullscreen();
            setIsFullscreen(true);
        } else {
            document.exitFullscreen();
            setIsFullscreen(false);
        }
    };

    // Update fullscreen state when it changes outside our control
    useEffect(() => {
        const handleFullscreenChange = () => {
            setIsFullscreen(!!document.fullscreenElement);
        };
        document.addEventListener('fullscreenchange', handleFullscreenChange);
        return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
    }, []);

    return (
        <div data-covers="right" className="fixed right-0 top-0 h-full w-12 bg-gray-800 border-l border-gray-700 
                        flex flex-col items-center z-50 shadow-lg">
            <div className="flex-1 min-h-[20px]" /> {/* Top buffer */}

            <div className="flex flex-col items-center space-y-4">
                <IconButton
                    onClick={onShare}
                    title="Share Fractal"
                >
                    <FiShare2 size={20} />
                </IconButton>

                <IconButton
                    onClick={handleScreenshot}
                    title="Save Screenshot"
                >
                    <FiDownload size={20} />
                </IconButton>

                <RandomFractalButton location="sidebar" onLoadFractal={onLoadFractal} />
            </div>

            <div className="flex-1" /> {/* Middle spacer */}

            <div className="flex flex-col items-center space-y-4">
                <IconButton onMouseDown={press(1)} onClick={click(1)} title="Zoom in (hold to keep going)">
                    <FiZoomIn size={20} />
                </IconButton>

                <IconButton onClick={toggleDive} title={diving ? 'Stop diving' : 'Dive forever'} isActive={diving}>
                    <BsInfinity size={20} />
                </IconButton>

                <IconButton onClick={onResetView} title="Reset view">
                    <FiHome size={20} />
                </IconButton>

                <IconButton onMouseDown={press(-1)} onClick={click(-1)} title="Zoom out (hold to keep going)">
                    <FiZoomOut size={20} />
                </IconButton>
            </div>

            <div className="flex-1" /> {/* Pre-fullscreen spacer */}

            <div className="flex flex-col items-center space-y-4">
                <IconButton
                    onClick={toggleFullscreen}
                    title={isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen"}
                >
                    {isFullscreen ? <FiMinimize size={20} /> : <FiMaximize size={20} />}
                </IconButton>
            </div>

            <div className="flex-1 min-h-[20px]" /> {/* Bottom buffer */}
        </div>
    );
}

export default RightSideBar;