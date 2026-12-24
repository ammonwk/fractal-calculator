import React, { useState, useRef, useEffect } from 'react';
import MathQuill, { addStyles as addMathquillStyles } from 'react-mathquill';
import VariableControl from './VariableControl';
import ToggleSwitch from './ToggleSwitch';
import Tooltip from './Tooltip';
import RandomFractalButton from './RandomFractalButton';
import { SCHEMES } from '../../engine/palettes.js';

addMathquillStyles();

// Base Components
const SectionHeader = ({ children, tooltip, onMouseEnter, onMouseLeave }) => (
    <div className="flex items-center space-x-2 mb-2">
        <h3 className="text-sm font-medium text-gray-200">{children}</h3>
        {tooltip && (
            <span
                className="inline-flex items-center justify-center w-4 h-4 rounded-full 
                         bg-gray-600 text-xs text-gray-200 cursor-help
                         hover:bg-gray-500 transition-colors"
                onMouseEnter={onMouseEnter}
                onMouseLeave={onMouseLeave}
                role="tooltip"
            >
                i
            </span>
        )}
    </div>
);

const Slider = ({ label, value, onChange, min, max, step, tooltip, onMouseEnter, onMouseLeave, displayValue }) => (
    <div className="space-y-2">
        <div className="flex justify-between items-center">
            <SectionHeader tooltip={tooltip} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}>
                {label}
            </SectionHeader>
            <span className="text-sm text-gray-400">{displayValue || value}</span>
        </div>
        <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={value}
            onChange={onChange}
            className="w-full h-2 bg-gray-700 rounded-lg cursor-pointer 
                     accent-blue-500 focus:outline-none focus:ring-2 
                     focus:ring-blue-500/50"
            aria-label={label}
        />
    </div>
);

const Select = ({ label, value, onChange, options, tooltip, onMouseEnter, onMouseLeave }) => (
    <div className="space-y-2">
        <SectionHeader tooltip={tooltip} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}>
            {label}
        </SectionHeader>
        <select
            value={value}
            onChange={onChange}
            className="w-full px-3 py-2 bg-gray-700/50 border border-gray-600 
                     rounded-lg appearance-none cursor-pointer
                     focus:border-blue-500 focus:outline-none
                     transition-colors"
            aria-label={label}
        >
            {options.map(option => (
                <option key={option} value={option}>{option}</option>
            ))}
        </select>
    </div>
);

function Controls({
    latexInput,
    setLatexInput,
    error,
    iterations,
    onIterationsChange,
    cutoff,
    onCutoffChange,
    colorScheme,
    onColorSchemeChange,
    variables,
    onVariableChange,
    onVariableDelete,
    onNewVariable,
    relief,
    setRelief,
    graphicsQuality,
    setGraphicsQuality,
    isJuliaSet,
    handleToggleChange,
    onLoadFractal
}) {
    const [isCollapsed, setIsCollapsed] = useState(() => window.innerWidth < 640);      // on a phone the picture comes first
    const [isExpanded, setIsExpanded] = useState(false);
    const firstLatex = useRef(latexInput).current;
    const [tooltip, setTooltip] = useState({
        visible: false,
        content: '',
        position: { top: 0, left: 0 }
    });

    // Effect for MathQuill styling
    useEffect(() => {
        const style = document.createElement("style");
        style.innerHTML = `
            .mq-editable-field,
            .mq-editable-field * {
                color: white !important;
                caret-color: white !important;
            }
            .mq-cursor {
                border-color: white !important;
            }
        `;
        document.head.appendChild(style);
        return () => document.head.removeChild(style);
    }, []);

    // Event handlers
    const handleIterationsChange = (event) => {
        const value = parseInt(event.target.value, 10);
        if (!isNaN(value) && value > 0) {
            onIterationsChange(value);
        }
    };

    const handleCutoffChange = (event) => {
        const value = parseFloat(event.target.value);
        if (!isNaN(value) && value >= 0) {
            onCutoffChange(value);
        }
    };

    const getGraphicsQualityText = () => {
        if (graphicsQuality > 75) return 'HD';
        if (graphicsQuality > 50) return 'Balanced';
        if (graphicsQuality > 25) return 'Performance';
        return 'Fast';
    };

    // UI state handlers
    const toggleExpand = () => setIsExpanded(!isExpanded);

    const handleMouseEnter = (content, event) => {
        const { clientX, clientY } = event;
        setTooltip({
            visible: true,
            content,
            position: { top: clientY, left: clientX + 10 }
        });
    };

    const handleMouseLeave = () => {
        setTooltip({ ...tooltip, visible: false });
    };

    return (
        <div className={`canvas-container ${isCollapsed ? 'w-16 delay-300' : 'w-64 delay-0'} transition-width duration-300`}>
            <div data-covers="left" className={`fixed w-64 flex-none transition-all duration-300 ease-in-out 
               ${isCollapsed ? '-translate-x-64' : 'translate-x-0'} 
               bg-gray-800 text-white shadow-lg h-full 
               flex flex-col border-r border-gray-700`}>
                <button
                    className={`absolute right-[-2rem] top-20 mr-8 p-2 text-sm text-white 
                                bg-gray-700 hover:bg-gray-600 transition-all
               ${isCollapsed
                            ? 'w-8 translate-x-8 rounded-r-md'
                            : 'w-8 rounded-l-md'} right-0`}
                    onClick={() => setIsCollapsed(!isCollapsed)}
                    aria-label={isCollapsed ? "Expand controls" : "Collapse controls"}
                    aria-expanded={!isCollapsed}
                >
                    {isCollapsed ? '>' : '<'}
                </button>
                <div className="h-full overflow-x-hidden">

                    {/* Main Content */}
                    <div className={`p-4 pt-28 space-y-4 overflow-y-auto transition-opacity duration-300 
                                                        ${isCollapsed ? 'opacity-0' : 'opacity-100'}`}>
                        {/* Equation Input Section */}
                        <div className="space-y-2">
                            <SectionHeader
                                tooltip="Enter the equation defining the fractal"
                                onMouseEnter={(e) => handleMouseEnter("Enter the equation defining the fractal. You can use variables, mathematical functions, and constants.", e)}
                                onMouseLeave={handleMouseLeave}
                            >
                                Fractal Equation
                            </SectionHeader>
                            <div className="relative">
                                <MathQuill
                                    latex={latexInput}
                                    onChange={(field) => setLatexInput(field.latex())}
                                    className="w-full bg-gray-700/50 
                                            border border-gray-600 rounded-lg p-3
                                            focus-within:border-blue-500 transition-colors"
                                />
                                {latexInput === firstLatex && (
                                    <div className="absolute top-3 right-3">
                                        <RandomFractalButton location="editor" onLoadFractal={onLoadFractal} />
                                    </div>
                                )}
                                {error && (
                                    <div className="mt-2 p-3 bg-red-500/10 border border-red-500/20 
                                                rounded-lg text-red-400 flex items-center justify-between">
                                        <span>{error.message}</span>
                                        {error.variableName && (
                                            <button
                                                className="px-3 py-1 bg-red-500/20 hover:bg-red-500/30 
                                                        rounded-md transition-colors"
                                                onClick={() => onNewVariable(error.variableName)}
                                            >
                                                Create Variable
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Fractal Type Toggle */}
                        <div className="space-y-2">
                            <SectionHeader
                                tooltip="Switch between Base Fractal and Julia Set"
                                onMouseEnter={(e) => handleMouseEnter("Switch between Base Fractal and Julia Set.", e)}
                                onMouseLeave={handleMouseLeave}
                            >
                                Fractal Type
                            </SectionHeader>
                            <ToggleSwitch
                                checked={isJuliaSet}
                                onChange={handleToggleChange}
                                leftLabel="Base Fractal"
                                rightLabel="Julia Set"
                            />
                        </div>

                        {/* Variables Section */}
                        {Object.keys(variables).length > 0 && (
                            <div className="space-y-2">
                                <SectionHeader>Variables</SectionHeader>
                                <div className="space-y-3">
                                    {Object.keys(variables).map((variableName) => (
                                        <VariableControl
                                            key={variableName}
                                            name={variableName}
                                            variable={variables[variableName]}
                                            onVariableChange={onVariableChange}
                                            onVariableDelete={onVariableDelete}
                                        />
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Color Scheme Select */}
                        <Select
                            label="Color Scheme"
                            value={colorScheme}
                            onChange={(event) => onColorSchemeChange(event.target.value)}
                            options={SCHEMES}
                            tooltip="Select the color scheme for the fractal"
                            onMouseEnter={(e) => handleMouseEnter("Select the color scheme used to display the fractal.", e)}
                            onMouseLeave={handleMouseLeave}
                        />

                        {/* Graphics Quality Slider */}
                        <div className="space-y-2">
                            <SectionHeader
                                tooltip="Adjust the graphics quality"
                                onMouseEnter={(e) => handleMouseEnter("Adjust the graphics quality. Higher settings provide better visuals but may reduce performance.", e)}
                                onMouseLeave={handleMouseLeave}
                            >
                                Graphics Quality: {getGraphicsQualityText()}
                            </SectionHeader>
                            <input
                                type="range"
                                min="0"
                                max="100"
                                value={graphicsQuality}
                                onChange={(event) => setGraphicsQuality(parseInt(event.target.value, 10))}
                                className="w-full h-2 bg-gray-700 rounded-lg cursor-pointer 
                                         accent-blue-500 graphics-quality-slider"
                                aria-label="Graphics quality"
                            />
                        </div>

                        {/* Advanced Options */}
                        <div className="border-t border-gray-700 pt-4">
                            <button
                                onClick={toggleExpand}
                                className="flex items-center justify-between w-full text-sm font-medium"
                                aria-expanded={isExpanded}
                                aria-controls="advanced-options"
                            >
                                <span>Advanced Options</span>
                                <span className={`transform transition-transform duration-200 
                                            ${isExpanded ? 'rotate-180' : ''}`}>
                                    ▼
                                </span>
                            </button>

                            <div
                                id="advanced-options"
                                className={`space-y-4 overflow-hidden transition-all duration-300 
                                        ${isExpanded ? 'max-h-96 opacity-100 mt-4' : 'max-h-0 opacity-0'}`}
                                aria-hidden={!isExpanded}
                            >
                                {/* Iterations Input */}
                                <div className="space-y-2">
                                    <SectionHeader
                                        tooltip="Control iteration count"
                                        onMouseEnter={(e) => handleMouseEnter("How many times the equation repeats at the starting zoom. It grows on its own as you zoom in, so raise it only to fill in dark areas.", e)}
                                        onMouseLeave={handleMouseLeave}
                                    >
                                        Iterations
                                    </SectionHeader>
                                    <input
                                        type="number"
                                        min="1"
                                        value={iterations}
                                        onChange={handleIterationsChange}
                                        className="w-full p-2 bg-gray-700/50 border border-gray-600 
                                                    rounded-lg text-white focus:border-blue-500 
                                                    focus:outline-none transition-colors"
                                    />
                                </div>

                                {/* Relief Slider */}
                                <Slider
                                    label="Relief"
                                    value={relief}
                                    onChange={(e) => setRelief(parseFloat(e.target.value))}
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    tooltip="Adjust lighting"
                                    onMouseEnter={(e) => handleMouseEnter("Lights the picture from one side so its contours stand out. Turn it down for flat color.", e)}
                                    onMouseLeave={handleMouseLeave}
                                    displayValue={`${Math.round(relief * 100)}%`}
                                />

                                {/* Cutoff Value Input */}
                                <div className="space-y-2">
                                    <SectionHeader
                                        tooltip="Set escape radius"
                                        onMouseEnter={(e) => handleMouseEnter("Sets the escape radius or threshold for the fractal calculation. Points beyond this value are considered outside the set.", e)}
                                        onMouseLeave={handleMouseLeave}
                                    >
                                        Cut-off Value
                                    </SectionHeader>
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.1"
                                        value={cutoff}
                                        onChange={handleCutoffChange}
                                        className="w-full p-2 bg-gray-700/50 border border-gray-600 
                                                    rounded-lg text-white focus:border-blue-500 
                                                    focus:outline-none transition-colors"
                                    />
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Tooltip */}
            <Tooltip
                content={tooltip.content}
                position={tooltip.position}
                visible={tooltip.visible}
            />
        </div>
    );
}

export default Controls;