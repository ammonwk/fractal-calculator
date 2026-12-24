import React, { useEffect, useRef, useState, useCallback } from 'react';
import Decimal from 'decimal.js';

// =============================================================================
// Configuration
// =============================================================================

Decimal.set({ precision: 150 });

const MAX_REFERENCES = 8;  // Maximum number of reference orbits
const GLITCH_SAMPLE_SIZE = 64; // Sample grid for glitch detection

// =============================================================================
// Web Worker: High-Precision Orbit Calculation
// =============================================================================

const workerCode = `
importScripts('https://cdnjs.cloudflare.com/ajax/libs/decimal.js/10.4.3/decimal.min.js');
Decimal.set({ precision: 150 });

self.onmessage = function(e) {
    const { centerX, centerY, maxIter, id } = e.data;

    try {
        const cx = new Decimal(centerX);
        const cy = new Decimal(centerY);
        let zx = new Decimal(0);
        let zy = new Decimal(0);

        const data = new Float32Array(maxIter * 4);
        let escapeIter = maxIter;

        for (let i = 0; i < maxIter; i++) {
            const zxNum = zx.toNumber();
            const zyNum = zy.toNumber();
            const mag2 = zxNum * zxNum + zyNum * zyNum;

            data[i * 4 + 0] = zxNum;
            data[i * 4 + 1] = zyNum;
            data[i * 4 + 2] = mag2;
            data[i * 4 + 3] = 0;

            if (mag2 > 400.0) {
                escapeIter = i;
                break;
            }

            const zx2 = zx.mul(zx);
            const zy2 = zy.mul(zy);
            const zxzy = zx.mul(zy);
            zx = zx2.sub(zy2).add(cx);
            zy = zxzy.add(zxzy).add(cy);
        }

        // Don't transfer - just send a copy so main thread can use it
        self.postMessage({
            id,
            success: true,
            buffer: Array.from(data),  // Convert to regular array for safe transfer
            escapeIter,
            centerX: centerX,
            centerY: centerY
        });

    } catch (err) {
        self.postMessage({ id, success: false, error: err.message });
    }
};
`;

// =============================================================================
// Shaders
// =============================================================================

const vertexShaderSource = `#version 300 es
in vec4 position;
void main() {
    gl_Position = position;
}`;

// Multi-reference perturbation shader
// Tries each reference in order until one works (doesn't glitch)
const fragmentShaderSource = `#version 300 es
precision highp float;

uniform vec2 u_resolution;
uniform int u_maxIter;
uniform float u_pixelScale;

// Multiple reference orbits stored in a single texture
// Layout: each row is one reference, columns are iterations
// Each texel: (Zx, Zy, |Z|², escapeFlag)
uniform sampler2D u_referenceOrbits;
uniform int u_numReferences;
uniform int u_orbitLength;  // iterations per reference

// Reference centers (high + low parts for precision)
uniform vec2 u_refCentersHigh[8];
uniform vec2 u_refCentersLow[8];
uniform int u_refEscapeIters[8];

// View center
uniform vec2 u_viewCenterHigh;
uniform vec2 u_viewCenterLow;

out vec4 outColor;

vec3 hsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

// Try perturbation with a specific reference
// Returns: x = escape iteration (0 if didn't escape), y = 1 if glitched
vec2 tryReference(int refIdx, float deltaCx, float deltaCy) {
    float deltaX = 0.0;
    float deltaY = 0.0;

    int escapeIter = u_refEscapeIters[refIdx];

    for (int i = 0; i < 8192; i++) {
        if (i >= u_maxIter || i >= escapeIter) break;

        // Fetch reference Z_n
        vec4 ref = texelFetch(u_referenceOrbits, ivec2(i, refIdx), 0);
        float Zx = ref.x;
        float Zy = ref.y;
        float refMag2 = ref.z;

        // Full point
        float zx = Zx + deltaX;
        float zy = Zy + deltaY;
        float mag2 = zx * zx + zy * zy;

        // Escape check
        if (mag2 > 256.0) {
            return vec2(float(i), 0.0); // Escaped, not glitched
        }

        // Glitch check: |delta|^2 > |Z|^2 means delta dominated (lost precision)
        float deltaMag2 = deltaX * deltaX + deltaY * deltaY;
        if (deltaMag2 > refMag2 * 1e6 && refMag2 > 1e-10) {
            return vec2(0.0, 1.0); // Glitched
        }

        // Perturbation iteration
        float twoZdX = 2.0 * (Zx * deltaX - Zy * deltaY);
        float twoZdY = 2.0 * (Zx * deltaY + Zy * deltaX);
        float dSqX = deltaX * deltaX - deltaY * deltaY;
        float dSqY = 2.0 * deltaX * deltaY;

        deltaX = twoZdX + dSqX + deltaCx;
        deltaY = twoZdY + dSqY + deltaCy;
    }

    return vec2(0.0, 0.0); // Didn't escape (in set)
}

void main() {
    float px = gl_FragCoord.x - u_resolution.x * 0.5;
    float py = gl_FragCoord.y - u_resolution.y * 0.5;

    // Pixel position in complex plane (relative to view center)
    float pixelX = px * u_pixelScale;
    float pixelY = py * u_pixelScale;

    float escapeIter = 0.0;
    bool glitched = true;

    // Try each reference until one works
    for (int r = 0; r < 8; r++) {
        if (r >= u_numReferences) break;

        // Delta C = (view center - ref center) + pixel offset
        float deltaCx = (u_viewCenterHigh.x - u_refCentersHigh[r].x)
                      + (u_viewCenterLow.x - u_refCentersLow[r].x)
                      + pixelX;
        float deltaCy = (u_viewCenterHigh.y - u_refCentersHigh[r].y)
                      + (u_viewCenterLow.y - u_refCentersLow[r].y)
                      + pixelY;

        vec2 result = tryReference(r, deltaCx, deltaCy);

        if (result.y < 0.5) {
            // This reference worked (no glitch)
            escapeIter = result.x;
            glitched = false;
            break;
        }
    }

    // Output
    if (glitched) {
        // Mark glitched pixels (will be used for rebasing)
        // Alpha = 0 means glitched
        outColor = vec4(0.5, 0.0, 0.5, 0.0);
    } else if (escapeIter > 0.5) {
        // Escaped - color based on iteration
        vec3 color = hsv2rgb(vec3(escapeIter / 100.0 + 0.6, 0.8, 1.0));
        outColor = vec4(color, 1.0);
    } else {
        // In set (black)
        outColor = vec4(0.0, 0.0, 0.0, 1.0);
    }
}`;

// =============================================================================
// Helpers
// =============================================================================

function createWorker() {
    const blob = new Blob([workerCode], { type: 'application/javascript' });
    return new Worker(URL.createObjectURL(blob));
}

function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        console.error('Shader error:', gl.getShaderInfoLog(shader));
        gl.deleteShader(shader);
        return null;
    }
    return shader;
}

function createProgram(gl, vsSource, fsSource) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        console.error('Link error:', gl.getProgramInfoLog(prog));
        return null;
    }
    return prog;
}

function splitFloat(decimalVal) {
    const val = decimalVal.toNumber();
    const high = Math.fround(val);
    const low = decimalVal.sub(high).toNumber();
    return { high, low };
}

// Find a reference point that doesn't escape quickly
// Searches in a spiral pattern around the center
function findGoodReference(centerX, centerY, pixelScale, maxIter) {
    const testIters = Math.min(maxIter, 500); // Quick test iterations

    // Test the center first
    let bestPoint = { x: centerX, y: centerY };
    let bestEscape = testEscape(centerX, centerY, testIters);

    if (bestEscape >= testIters) {
        return bestPoint; // Center is in set, use it
    }

    // Search in spiral pattern
    const searchRadius = 200; // pixels
    const numRings = 10;
    const pointsPerRing = 16;

    for (let ring = 1; ring <= numRings && bestEscape < testIters; ring++) {
        const radius = (ring / numRings) * searchRadius * pixelScale;

        for (let p = 0; p < pointsPerRing; p++) {
            const angle = (p / pointsPerRing) * Math.PI * 2;
            const testX = centerX.add(Math.cos(angle) * radius);
            const testY = centerY.add(Math.sin(angle) * radius);

            const escape = testEscape(testX, testY, testIters);
            if (escape > bestEscape) {
                bestEscape = escape;
                bestPoint = { x: testX, y: testY };

                if (bestEscape >= testIters) {
                    return bestPoint; // Found a point in the set
                }
            }
        }
    }

    console.log(`Best reference escapes at iter ${bestEscape}`);
    return bestPoint;
}

// Quick escape test using standard precision
function testEscape(cx, cy, maxIter) {
    const cxNum = cx.toNumber();
    const cyNum = cy.toNumber();
    let zx = 0, zy = 0;

    for (let i = 0; i < maxIter; i++) {
        const zx2 = zx * zx;
        const zy2 = zy * zy;
        if (zx2 + zy2 > 4) return i;
        zy = 2 * zx * zy + cyNum;
        zx = zx2 - zy2 + cxNum;
    }
    return maxIter;
}

// =============================================================================
// Reference Orbit Manager
// =============================================================================

class ReferenceManager {
    constructor(maxIter) {
        this.references = []; // Array of {centerX, centerY, escapeIter, data}
        this.maxIter = maxIter;
        this.texture = null;
        this.pendingRequests = new Map();
        this.worker = createWorker();
        this.requestId = 0;

        this.worker.onmessage = (e) => {
            const { id, success, buffer, escapeIter, centerX, centerY } = e.data;
            const callback = this.pendingRequests.get(id);
            if (callback && success) {
                // Convert array back to Float32Array
                const data = new Float32Array(buffer);
                callback({
                    centerX: new Decimal(centerX),
                    centerY: new Decimal(centerY),
                    escapeIter,
                    data
                });
            }
            this.pendingRequests.delete(id);
        };
    }

    clear() {
        this.references = [];
    }

    async addReference(centerX, centerY) {
        return new Promise((resolve) => {
            const id = this.requestId++;

            this.pendingRequests.set(id, (result) => {
                this.references.push({
                    centerX: result.centerX,
                    centerY: result.centerY,
                    escapeIter: result.escapeIter,
                    data: result.data,
                    id
                });
                resolve(result);
            });

            this.worker.postMessage({
                centerX: centerX.toString(),
                centerY: centerY.toString(),
                maxIter: this.maxIter,
                id
            });
        });
    }

    // Upload all references to a single texture (rows = references, cols = iterations)
    uploadToTexture(gl) {
        if (this.references.length === 0) return null;

        const width = this.maxIter;
        const height = MAX_REFERENCES;
        const data = new Float32Array(width * height * 4);

        for (let r = 0; r < this.references.length; r++) {
            const ref = this.references[r];
            if (!ref.data) continue;
            for (let i = 0; i < Math.min(ref.data.length, width * 4); i++) {
                data[r * width * 4 + i] = ref.data[i] || 0;
            }
        }

        if (!this.texture) {
            this.texture = gl.createTexture();
        }

        gl.bindTexture(gl.TEXTURE_2D, this.texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);

        return this.texture;
    }

    destroy() {
        this.worker.terminate();
    }
}

// =============================================================================
// Main Component
// =============================================================================

export default function DeepZoomExperiment() {
    const canvasRef = useRef(null);
    const glRef = useRef(null);
    const programRef = useRef(null);
    const refManagerRef = useRef(null);
    const animationRef = useRef(null);

    const viewRef = useRef({
        zoom: 1.0,
        centerX: new Decimal('-0.75'),
        centerY: new Decimal('0.0'),
        width: 800,
        height: 600
    });

    const [uiState, setUiState] = useState({
        zoom: 1.0,
        x: '-0.75',
        y: '0.0',
        maxIter: 2048,
        numRefs: 0,
        status: 'Initializing...'
    });

    const uniformsRef = useRef({});
    const isComputingRef = useRef(false);
    const needsRebaseRef = useRef(true);

    // Detect glitched regions by sampling the framebuffer
    const detectGlitches = useCallback((gl, width, height) => {
        const pixels = new Uint8Array(4 * GLITCH_SAMPLE_SIZE * GLITCH_SAMPLE_SIZE);
        const stepX = Math.floor(width / GLITCH_SAMPLE_SIZE);
        const stepY = Math.floor(height / GLITCH_SAMPLE_SIZE);

        // Sample grid of pixels
        const glitchedPoints = [];

        for (let sy = 0; sy < GLITCH_SAMPLE_SIZE; sy++) {
            for (let sx = 0; sx < GLITCH_SAMPLE_SIZE; sx++) {
                const x = sx * stepX;
                const y = sy * stepY;

                const pixel = new Uint8Array(4);
                gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);

                // Alpha = 0 means glitched (from shader)
                if (pixel[3] === 0) {
                    // Convert to complex plane coordinates
                    const px = x - width / 2;
                    const py = y - height / 2;
                    const scale = 4.0 / (viewRef.current.zoom * height);

                    glitchedPoints.push({
                        x: viewRef.current.centerX.add(px * scale),
                        y: viewRef.current.centerY.add(py * scale),
                        screenX: x,
                        screenY: y
                    });
                }
            }
        }

        return glitchedPoints;
    }, []);

    // Find center of glitched region (simple: just pick first one)
    const findGlitchCenter = useCallback((glitchedPoints) => {
        if (glitchedPoints.length === 0) return null;

        // For now, just return the first glitched point
        // A better approach would cluster and find centroid
        return glitchedPoints[0];
    }, []);

    // Main rebase loop
    const performRebase = useCallback(async () => {
        const gl = glRef.current;
        const refManager = refManagerRef.current;
        if (!gl || !refManager || isComputingRef.current) return;

        isComputingRef.current = true;
        setUiState(prev => ({ ...prev, status: 'Finding good reference...' }));

        // Clear old references and start fresh
        refManager.clear();

        // Find a reference point that doesn't escape quickly
        const view = viewRef.current;
        const pixelScale = 4.0 / (view.zoom * view.height);
        const refPoint = findGoodReference(view.centerX, view.centerY, pixelScale, uiState.maxIter);

        setUiState(prev => ({ ...prev, status: 'Computing reference orbit...' }));

        // Add primary reference
        await refManager.addReference(refPoint.x, refPoint.y);
        refManager.uploadToTexture(gl);

        setUiState(prev => ({ ...prev, numRefs: refManager.references.length }));

        // Iterative rebasing: render, detect glitches, add reference, repeat
        for (let pass = 0; pass < MAX_REFERENCES - 1; pass++) {
            // Render current state
            renderFrame(gl);

            // Detect glitches
            const glitched = detectGlitches(gl, viewRef.current.width, viewRef.current.height);

            if (glitched.length === 0) {
                // No more glitches!
                setUiState(prev => ({ ...prev, status: `Ready (${refManager.references.length} refs)` }));
                break;
            }

            // Find a point to use as new reference
            const newRefPoint = findGlitchCenter(glitched);
            if (!newRefPoint) break;

            setUiState(prev => ({
                ...prev,
                status: `Adding reference ${refManager.references.length + 1}...`,
                numRefs: refManager.references.length
            }));

            // Compute new reference orbit
            await refManager.addReference(newRefPoint.x, newRefPoint.y);
            refManager.uploadToTexture(gl);

            setUiState(prev => ({ ...prev, numRefs: refManager.references.length }));
        }

        isComputingRef.current = false;
        needsRebaseRef.current = false;
        setUiState(prev => ({
            ...prev,
            status: `Ready (${refManager.references.length} refs)`,
            numRefs: refManager.references.length
        }));
    }, [detectGlitches, findGlitchCenter, uiState.maxIter]);

    // Render a single frame
    const renderFrame = useCallback((gl) => {
        const program = programRef.current;
        const refManager = refManagerRef.current;
        const u = uniformsRef.current;

        if (!program || !refManager || refManager.references.length === 0) return;

        const view = viewRef.current;
        const pixelScale = 4.0 / (view.zoom * view.height);

        // View center split
        const vcx = splitFloat(view.centerX);
        const vcy = splitFloat(view.centerY);

        gl.useProgram(program);
        gl.uniform2f(u.resolution, view.width, view.height);
        gl.uniform1i(u.maxIter, uiState.maxIter);
        gl.uniform1f(u.pixelScale, pixelScale);
        gl.uniform1i(u.numReferences, refManager.references.length);
        gl.uniform1i(u.orbitLength, uiState.maxIter);

        gl.uniform2f(u.viewCenterHigh, vcx.high, vcy.high);
        gl.uniform2f(u.viewCenterLow, vcx.low, vcy.low);

        // Upload reference centers
        const highX = [], highY = [], lowX = [], lowY = [], escapes = [];
        for (let i = 0; i < MAX_REFERENCES; i++) {
            const ref = refManager.references[i];
            if (ref) {
                const cx = splitFloat(ref.centerX);
                const cy = splitFloat(ref.centerY);
                highX.push(cx.high); highY.push(cy.high);
                lowX.push(cx.low); lowY.push(cy.low);
                escapes.push(ref.escapeIter);
            } else {
                highX.push(0); highY.push(0);
                lowX.push(0); lowY.push(0);
                escapes.push(0);
            }
        }

        for (let i = 0; i < MAX_REFERENCES; i++) {
            gl.uniform2f(u.refCentersHigh[i], highX[i], highY[i]);
            gl.uniform2f(u.refCentersLow[i], lowX[i], lowY[i]);
            gl.uniform1i(u.refEscapeIters[i], escapes[i]);
        }

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, refManager.texture);
        gl.uniform1i(u.referenceOrbits, 0);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
    }, [uiState.maxIter]);

    // Initialize
    useEffect(() => {
        const canvas = canvasRef.current;
        const gl = canvas.getContext('webgl2', {
            alpha: true,
            preserveDrawingBuffer: true // Needed for readPixels
        });
        if (!gl) {
            alert('WebGL2 required');
            return;
        }

        gl.getExtension('EXT_color_buffer_float');
        glRef.current = gl;

        const program = createProgram(gl, vertexShaderSource, fragmentShaderSource);
        if (!program) return;
        programRef.current = program;

        // Get uniform locations
        const u = {
            resolution: gl.getUniformLocation(program, 'u_resolution'),
            maxIter: gl.getUniformLocation(program, 'u_maxIter'),
            pixelScale: gl.getUniformLocation(program, 'u_pixelScale'),
            referenceOrbits: gl.getUniformLocation(program, 'u_referenceOrbits'),
            numReferences: gl.getUniformLocation(program, 'u_numReferences'),
            orbitLength: gl.getUniformLocation(program, 'u_orbitLength'),
            viewCenterHigh: gl.getUniformLocation(program, 'u_viewCenterHigh'),
            viewCenterLow: gl.getUniformLocation(program, 'u_viewCenterLow'),
            refCentersHigh: [],
            refCentersLow: [],
            refEscapeIters: []
        };

        for (let i = 0; i < MAX_REFERENCES; i++) {
            u.refCentersHigh.push(gl.getUniformLocation(program, `u_refCentersHigh[${i}]`));
            u.refCentersLow.push(gl.getUniformLocation(program, `u_refCentersLow[${i}]`));
            u.refEscapeIters.push(gl.getUniformLocation(program, `u_refEscapeIters[${i}]`));
        }
        uniformsRef.current = u;

        // Quad buffer
        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, -1,1, 1,-1, 1,1]), gl.STATIC_DRAW);
        const posLoc = gl.getAttribLocation(program, 'position');
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

        // Reference manager
        refManagerRef.current = new ReferenceManager(uiState.maxIter);

        // Resize handler
        const resize = () => {
            canvas.width = window.innerWidth;
            canvas.height = window.innerHeight;
            gl.viewport(0, 0, canvas.width, canvas.height);
            viewRef.current.width = canvas.width;
            viewRef.current.height = canvas.height;
            needsRebaseRef.current = true;
        };
        window.addEventListener('resize', resize);
        resize();

        // Initial rebase
        performRebase();

        // Render loop
        const animate = () => {
            animationRef.current = requestAnimationFrame(animate);

            if (needsRebaseRef.current && !isComputingRef.current) {
                performRebase();
            } else if (!isComputingRef.current) {
                renderFrame(gl);
            }
        };
        animate();

        return () => {
            window.removeEventListener('resize', resize);
            cancelAnimationFrame(animationRef.current);
            refManagerRef.current?.destroy();
        };
    }, [performRebase, renderFrame, uiState.maxIter]);

    // Trigger rebase when maxIter changes
    useEffect(() => {
        if (refManagerRef.current) {
            refManagerRef.current.maxIter = uiState.maxIter;
            needsRebaseRef.current = true;
        }
    }, [uiState.maxIter]);

    // Mouse handlers
    const isDragging = useRef(false);
    const lastMouse = useRef({ x: 0, y: 0 });

    const handleMouseDown = (e) => {
        isDragging.current = true;
        lastMouse.current = { x: e.clientX, y: e.clientY };
    };

    const handleMouseMove = (e) => {
        if (!isDragging.current) return;

        const dx = e.clientX - lastMouse.current.x;
        const dy = e.clientY - lastMouse.current.y;
        lastMouse.current = { x: e.clientX, y: e.clientY };

        const scale = 4.0 / (viewRef.current.zoom * viewRef.current.height);
        viewRef.current.centerX = viewRef.current.centerX.sub(dx * scale);
        viewRef.current.centerY = viewRef.current.centerY.add(dy * scale);

        setUiState(prev => ({
            ...prev,
            x: viewRef.current.centerX.toPrecision(15),
            y: viewRef.current.centerY.toPrecision(15)
        }));
    };

    const handleMouseUp = () => {
        if (isDragging.current) {
            isDragging.current = false;
            needsRebaseRef.current = true;
        }
    };

    const handleWheel = (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        viewRef.current.zoom *= factor;
        setUiState(prev => ({ ...prev, zoom: viewRef.current.zoom }));
        needsRebaseRef.current = true;
    };

    return (
        <div style={{ position: 'relative', width: '100vw', height: '100vh', background: '#000' }}>
            <canvas
                ref={canvasRef}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseUp}
                onWheel={handleWheel}
                style={{ width: '100%', height: '100%', cursor: 'crosshair', display: 'block' }}
            />

            {/* HUD */}
            <div style={{
                position: 'absolute', top: 10, left: 10,
                background: 'rgba(0,0,0,0.85)', color: '#0f0',
                padding: '12px 16px', borderRadius: 6,
                fontFamily: 'monospace', fontSize: 13, lineHeight: 1.6
            }}>
                <div style={{ fontWeight: 'bold', color: '#0ff', marginBottom: 8 }}>
                    Multi-Reference Perturbation
                </div>
                <div>Zoom: {uiState.zoom.toExponential(2)}</div>
                <div style={{ fontSize: 11, opacity: 0.7 }}>X: {uiState.x}</div>
                <div style={{ fontSize: 11, opacity: 0.7 }}>Y: {uiState.y}</div>
                <div style={{ marginTop: 8, borderTop: '1px solid #333', paddingTop: 8 }}>
                    <div>Iterations: {uiState.maxIter}</div>
                    <div>References: {uiState.numRefs}</div>
                    <div style={{ color: isComputingRef.current ? '#ff0' : '#0f0' }}>
                        {uiState.status}
                    </div>
                </div>
            </div>

            {/* Controls */}
            <div style={{ position: 'absolute', top: 10, right: 10, display: 'flex', gap: 8 }}>
                <button
                    onClick={() => setUiState(prev => ({ ...prev, maxIter: prev.maxIter * 2 }))}
                    style={btnStyle}
                >
                    More Iter
                </button>
                <button
                    onClick={() => {
                        viewRef.current = {
                            ...viewRef.current,
                            zoom: 1.0,
                            centerX: new Decimal('-0.75'),
                            centerY: new Decimal('0.0')
                        };
                        setUiState(prev => ({ ...prev, zoom: 1.0, x: '-0.75', y: '0.0' }));
                        needsRebaseRef.current = true;
                    }}
                    style={btnStyle}
                >
                    Reset
                </button>
                <button
                    onClick={() => { needsRebaseRef.current = true; }}
                    style={btnStyle}
                >
                    Force Rebase
                </button>
            </div>

            <div style={{
                position: 'absolute', bottom: 10, left: 10,
                color: '#666', fontFamily: 'monospace', fontSize: 11
            }}>
                Drag to pan • Scroll to zoom • Magenta = needs more references
            </div>
        </div>
    );
}

const btnStyle = {
    background: 'rgba(0,0,0,0.8)',
    color: '#fff',
    border: '1px solid #555',
    padding: '8px 14px',
    borderRadius: 4,
    fontFamily: 'monospace',
    fontSize: 12,
    cursor: 'pointer'
};
