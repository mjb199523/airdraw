/**
 * AirDraw — Air Writing with Hand Gestures
 * ==========================================
 * Uses MediaPipe Hands to detect hand landmarks and track
 * the index fingertip for drawing on a canvas overlay.
 *
 * Gestures:
 *   ☝️ Index finger up (only) → Draw
 *   ✊ Fist (all fingers down) → Stop drawing
 *   ✌️ Two fingers (index + middle) → Clear canvas
 */

// ============================================================
// DOM Elements
// ============================================================
const videoEl       = document.getElementById('webcam');
const drawCanvas    = document.getElementById('drawing-canvas');
const landmarkCanvas = document.getElementById('landmark-canvas');
const drawCtx       = drawCanvas.getContext('2d');
const landmarkCtx   = landmarkCanvas.getContext('2d');

const cursorEl      = document.getElementById('cursor-indicator');
const gestureIndicator = document.getElementById('gesture-indicator');
const gestureDot    = document.getElementById('gesture-dot');
const gestureText   = document.getElementById('gesture-text');
const gestureHints  = document.getElementById('gesture-hints');
const loadingOverlay = document.getElementById('loading-overlay');
const loadingStatus = document.getElementById('loading-status');
const noCamera      = document.getElementById('no-camera');
const toastEl       = document.getElementById('toast');

// Controls
const colorPalette  = document.getElementById('color-palette');
const strokeSizeEl  = document.getElementById('stroke-size');
const smoothingEl   = document.getElementById('smoothing');
const sizeValueEl   = document.getElementById('size-value');
const smoothValueEl = document.getElementById('smooth-value');
const btnUndo       = document.getElementById('btn-undo');
const btnClear      = document.getElementById('btn-clear');
const btnSave       = document.getElementById('btn-save');
const btnToggleHints = document.getElementById('btn-toggle-hints');
const toggleLandmarks = document.getElementById('toggle-landmarks');
const toggleMirror  = document.getElementById('toggle-mirror');
const statStrokes   = document.getElementById('stat-strokes');
const statFps       = document.getElementById('stat-fps');

// ============================================================
// State
// ============================================================
let currentColor    = '#00f5d4';
let strokeSize      = 4;
let smoothingFactor = 5;
let showLandmarks   = true;
let mirrorMode      = true;
let isDrawing       = false;
let hintsVisible    = true;

// Store all completed strokes for persistence and undo
let strokes         = [];        // Array of stroke objects
let currentStroke   = null;      // Active stroke being drawn

// Smoothing buffer for fingertip position
let posBuffer       = [];

// FPS tracking
let frameCount      = 0;
let lastFpsUpdate   = performance.now();

// Cooldown for clear gesture (prevent rapid-fire)
let clearCooldown   = false;

// Move mode state
let appMode             = 'draw';  // 'draw' or 'move'
let selectedStrokeIndex = -1;
let isDragging          = false;
let lastDragPos         = null;

// ============================================================
// Canvas Sizing
// ============================================================
function resizeCanvases() {
    const area = document.getElementById('canvas-area');
    const w = area.clientWidth;
    const h = area.clientHeight;

    drawCanvas.width  = w;
    drawCanvas.height = h;
    landmarkCanvas.width  = w;
    landmarkCanvas.height = h;

    // Redraw all strokes after resize
    redrawAllStrokes();
}

window.addEventListener('resize', resizeCanvases);

// ============================================================
// Drawing Functions
// ============================================================

/**
 * Redraw all persisted strokes onto the drawing canvas.
 * Called after resize, undo, or clear operations.
 */
function redrawAllStrokes() {
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);

    for (const stroke of strokes) {
        drawStroke(stroke);
    }
}

/**
 * Draw a single stroke object onto the canvas.
 * Uses quadratic bezier curves for smooth rendering.
 */
function drawStroke(stroke) {
    if (stroke.points.length < 2) return;

    drawCtx.beginPath();
    drawCtx.strokeStyle = stroke.color;
    drawCtx.lineWidth   = stroke.size;
    drawCtx.lineCap     = 'round';
    drawCtx.lineJoin    = 'round';
    drawCtx.globalAlpha = 0.9;

    // Start from first point
    drawCtx.moveTo(stroke.points[0].x, stroke.points[0].y);

    // Use quadratic bezier for smooth curves
    for (let i = 1; i < stroke.points.length - 1; i++) {
        const cp = stroke.points[i];
        const np = stroke.points[i + 1];
        const midX = (cp.x + np.x) / 2;
        const midY = (cp.y + np.y) / 2;
        drawCtx.quadraticCurveTo(cp.x, cp.y, midX, midY);
    }

    // Draw to last point
    const last = stroke.points[stroke.points.length - 1];
    drawCtx.lineTo(last.x, last.y);
    drawCtx.stroke();
    drawCtx.globalAlpha = 1;
}

/**
 * Add a point to the current active stroke and render incrementally.
 */
function addDrawPoint(x, y) {
    if (!currentStroke) {
        // Start a new stroke
        currentStroke = {
            color: currentColor,
            size: strokeSize,
            points: [{ x, y }]
        };
    } else {
        currentStroke.points.push({ x, y });

        // Incremental draw: render only the latest segment
        const pts = currentStroke.points;
        if (pts.length >= 3) {
            const i = pts.length - 2;
            const cp = pts[i];
            const np = pts[i + 1];
            const pp = pts[i - 1];

            drawCtx.beginPath();
            drawCtx.strokeStyle = currentStroke.color;
            drawCtx.lineWidth   = currentStroke.size;
            drawCtx.lineCap     = 'round';
            drawCtx.lineJoin    = 'round';
            drawCtx.globalAlpha = 0.9;

            const startX = (pp.x + cp.x) / 2;
            const startY = (pp.y + cp.y) / 2;
            const endX   = (cp.x + np.x) / 2;
            const endY   = (cp.y + np.y) / 2;

            drawCtx.moveTo(startX, startY);
            drawCtx.quadraticCurveTo(cp.x, cp.y, endX, endY);
            drawCtx.stroke();
            drawCtx.globalAlpha = 1;
        }
    }
}

/**
 * End the current stroke and persist it.
 */
function endStroke() {
    if (currentStroke && currentStroke.points.length > 1) {
        strokes.push(currentStroke);
        statStrokes.textContent = strokes.length;
    }
    currentStroke = null;
}

// ============================================================
// Gesture Detection
// ============================================================

/**
 * Determine if a finger is extended by comparing tip distance
 * to the palm base vs the PIP joint distance to the palm base.
 */
function isFingerExtended(landmarks, tipIdx, pipIdx) {
    const tip = landmarks[tipIdx];
    const pip = landmarks[pipIdx];
    const wrist = landmarks[0];

    // Compare y-positions (lower y = higher on screen)
    // Finger is extended if tip is above pip
    const tipToWrist = Math.hypot(tip.x - wrist.x, tip.y - wrist.y);
    const pipToWrist = Math.hypot(pip.x - wrist.x, pip.y - wrist.y);

    return tipToWrist > pipToWrist;
}

/**
 * Check if the thumb is extended.
 */
function isThumbExtended(landmarks) {
    const thumbTip = landmarks[4];
    const thumbIP  = landmarks[3];
    const wrist    = landmarks[0];

    const tipToWrist = Math.hypot(thumbTip.x - wrist.x, thumbTip.y - wrist.y);
    const ipToWrist  = Math.hypot(thumbIP.x - wrist.x, thumbIP.y - wrist.y);

    return tipToWrist > ipToWrist;
}

/**
 * Detect the current gesture from hand landmarks.
 * Returns: 'draw', 'stop', 'clear', or 'none'
 */
function detectGesture(landmarks) {
    const indexUp  = isFingerExtended(landmarks, 8, 6);
    const middleUp = isFingerExtended(landmarks, 12, 10);
    const ringUp   = isFingerExtended(landmarks, 16, 14);
    const pinkyUp  = isFingerExtended(landmarks, 20, 18);
    const thumbUp  = isThumbExtended(landmarks);

    // ✌️ Two fingers (index + middle up, others down) → Clear
    if (indexUp && middleUp && !ringUp && !pinkyUp) {
        return 'clear';
    }

    // ☝️ Only index finger up → Draw
    if (indexUp && !middleUp && !ringUp && !pinkyUp) {
        return 'draw';
    }

    // ✊ Fist (no fingers extended) → Stop
    if (!indexUp && !middleUp && !ringUp && !pinkyUp && !thumbUp) {
        return 'stop';
    }

    // Default: stop drawing
    return 'stop';
}

// ============================================================
// Position Smoothing
// ============================================================

/**
 * Apply exponential moving average smoothing to the position.
 */
function smoothPosition(x, y) {
    posBuffer.push({ x, y });

    // Keep buffer size limited
    const maxBuf = Math.max(2, smoothingFactor);
    if (posBuffer.length > maxBuf) {
        posBuffer.shift();
    }

    // Weighted average (more recent = more weight)
    let totalWeight = 0;
    let sx = 0, sy = 0;
    for (let i = 0; i < posBuffer.length; i++) {
        const weight = i + 1;
        sx += posBuffer[i].x * weight;
        sy += posBuffer[i].y * weight;
        totalWeight += weight;
    }

    return {
        x: sx / totalWeight,
        y: sy / totalWeight
    };
}

// ============================================================
// Move Mode Helpers
// ============================================================

/**
 * Find the nearest stroke to a given point.
 * Returns the index in the strokes array, or -1 if none found.
 */
function findStrokeAtPoint(x, y) {
    const threshold = 100; // Increased from 30 for easier grabbing
    let closestIdx = -1;
    let closestDist = threshold;

    for (let i = strokes.length - 1; i >= 0; i--) {
        const stroke = strokes[i];
        for (const p of stroke.points) {
            const dist = Math.hypot(p.x - x, p.y - y);
            if (dist < closestDist) {
                closestDist = dist;
                closestIdx = i;
            }
        }
    }
    return closestIdx;
}

/**
 * Translate all points in a stroke by (dx, dy).
 */
function moveStroke(strokeIndex, dx, dy) {
    const stroke = strokes[strokeIndex];
    for (const p of stroke.points) {
        p.x += dx;
        p.y += dy;
    }
}

/**
 * Draw a selection highlight (dashed bounding box) around a stroke.
 */
function drawSelectionHighlight(strokeIndex) {
    if (strokeIndex < 0 || strokeIndex >= strokes.length) return;
    const stroke = strokes[strokeIndex];
    if (stroke.points.length < 2) return;

    let minX = Infinity, minY = Infinity;
    let maxX = -Infinity, maxY = -Infinity;
    for (const p of stroke.points) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
    }

    const pad = 18;
    minX -= pad; minY -= pad;
    maxX += pad; maxY += pad;
    const r = 10;

    drawCtx.save();
    drawCtx.strokeStyle = 'rgba(67, 97, 238, 0.8)';
    drawCtx.lineWidth = 2;
    drawCtx.setLineDash([8, 5]);
    drawCtx.shadowColor = 'rgba(67, 97, 238, 0.5)';
    drawCtx.shadowBlur = 14;

    drawCtx.beginPath();
    drawCtx.moveTo(minX + r, minY);
    drawCtx.lineTo(maxX - r, minY);
    drawCtx.arcTo(maxX, minY, maxX, minY + r, r);
    drawCtx.lineTo(maxX, maxY - r);
    drawCtx.arcTo(maxX, maxY, maxX - r, maxY, r);
    drawCtx.lineTo(minX + r, maxY);
    drawCtx.arcTo(minX, maxY, minX, maxY - r, r);
    drawCtx.lineTo(minX, minY + r);
    drawCtx.arcTo(minX, minY, minX + r, minY, r);
    drawCtx.closePath();
    drawCtx.stroke();

    // Draw corner handles
    drawCtx.setLineDash([]);
    drawCtx.shadowBlur = 0;
    drawCtx.fillStyle = 'rgba(67, 97, 238, 0.9)';
    const handleSize = 5;
    const corners = [
        [minX, minY], [maxX, minY],
        [minX, maxY], [maxX, maxY]
    ];
    for (const [cx, cy] of corners) {
        drawCtx.beginPath();
        drawCtx.arc(cx, cy, handleSize, 0, Math.PI * 2);
        drawCtx.fill();
    }

    drawCtx.restore();
}

// ============================================================
// Landmark Rendering
// ============================================================

const HAND_CONNECTIONS = [
    [0, 1], [1, 2], [2, 3], [3, 4],         // Thumb
    [0, 5], [5, 6], [6, 7], [7, 8],         // Index
    [0, 9], [9, 10], [10, 11], [11, 12],    // Middle
    [0, 13], [13, 14], [14, 15], [15, 16],  // Ring
    [0, 17], [17, 18], [18, 19], [19, 20],  // Pinky
    [5, 9], [9, 13], [13, 17]               // Palm
];

function drawLandmarks(landmarks) {
    landmarkCtx.clearRect(0, 0, landmarkCanvas.width, landmarkCanvas.height);

    if (!showLandmarks) return;

    const w = landmarkCanvas.width;
    const h = landmarkCanvas.height;

    // Draw connections
    landmarkCtx.strokeStyle = 'rgba(0, 245, 212, 0.3)';
    landmarkCtx.lineWidth = 2;

    for (const [a, b] of HAND_CONNECTIONS) {
        const ax = mirrorMode ? (1 - landmarks[a].x) * w : landmarks[a].x * w;
        const ay = landmarks[a].y * h;
        const bx = mirrorMode ? (1 - landmarks[b].x) * w : landmarks[b].x * w;
        const by = landmarks[b].y * h;

        landmarkCtx.beginPath();
        landmarkCtx.moveTo(ax, ay);
        landmarkCtx.lineTo(bx, by);
        landmarkCtx.stroke();
    }

    // Draw points
    for (let i = 0; i < landmarks.length; i++) {
        const lx = mirrorMode ? (1 - landmarks[i].x) * w : landmarks[i].x * w;
        const ly = landmarks[i].y * h;

        landmarkCtx.beginPath();
        landmarkCtx.arc(lx, ly, i === 8 ? 6 : 3, 0, Math.PI * 2);
        landmarkCtx.fillStyle = i === 8 ? 'rgba(0, 245, 212, 0.9)' : 'rgba(255, 255, 255, 0.5)';
        landmarkCtx.fill();
    }
}

// ============================================================
// MediaPipe Hands Setup
// ============================================================

function onResults(results) {
    // FPS counter
    frameCount++;
    const now = performance.now();
    if (now - lastFpsUpdate >= 1000) {
        statFps.textContent = frameCount;
        frameCount = 0;
        lastFpsUpdate = now;
    }

    const w = drawCanvas.width;
    const h = drawCanvas.height;

    // Clear landmark canvas each frame
    landmarkCtx.clearRect(0, 0, w, h);

    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
        const landmarks = results.multiHandLandmarks[0];

        // Draw hand skeleton
        drawLandmarks(landmarks);

        // Get index fingertip position (landmark 8)
        const rawX = landmarks[8].x;
        const rawY = landmarks[8].y;

        // Mirror the x-coordinate if in mirror mode
        const tipX = mirrorMode ? (1 - rawX) * w : rawX * w;
        const tipY = rawY * h;

        // Smooth the position
        const smoothed = smoothPosition(tipX, tipY);

        // Update cursor position
        cursorEl.style.left = smoothed.x + 'px';
        cursorEl.style.top  = smoothed.y + 'px';
        cursorEl.classList.add('active');

        // Detect gesture
        const gesture = detectGesture(landmarks);

        if (gesture === 'draw') {
            if (appMode === 'draw') {
                // --- DRAW MODE ---
                if (!isDrawing) {
                    isDrawing = true;
                    posBuffer = [{ x: smoothed.x, y: smoothed.y }];
                }

                addDrawPoint(smoothed.x, smoothed.y);

                // Update UI
                cursorEl.classList.add('drawing');
                cursorEl.classList.remove('fist', 'moving');
                gestureIndicator.className = 'gesture-indicator drawing';
                gestureText.textContent = '☝️ Drawing…';

            } else {
                // --- MOVE MODE ---
                if (!isDragging) {
                    const idx = findStrokeAtPoint(smoothed.x, smoothed.y);
                    if (idx >= 0) {
                        selectedStrokeIndex = idx;
                        isDragging = true;
                        lastDragPos = { x: smoothed.x, y: smoothed.y };
                        showToast('✋ Grabbed stroke — move your finger');
                    }
                    // Show selection preview
                    if (selectedStrokeIndex >= 0) {
                        redrawAllStrokes();
                        drawSelectionHighlight(selectedStrokeIndex);
                    }
                } else {
                    // Dragging — translate the stroke
                    const dx = smoothed.x - lastDragPos.x;
                    const dy = smoothed.y - lastDragPos.y;
                    moveStroke(selectedStrokeIndex, dx, dy);
                    lastDragPos = { x: smoothed.x, y: smoothed.y };
                    redrawAllStrokes();
                    drawSelectionHighlight(selectedStrokeIndex);
                }

                // Update UI for move mode
                cursorEl.classList.add('moving');
                cursorEl.classList.remove('drawing', 'fist');
                gestureIndicator.className = 'gesture-indicator moving';
                gestureText.textContent = isDragging ? '✋ Moving stroke…' : '☝️ Point at a stroke to grab';
            }

        } else if (gesture === 'clear') {
            // End any ongoing drawing or moving
            if (isDrawing) {
                endStroke();
                isDrawing = false;
            }
            if (isDragging) {
                isDragging = false;
                selectedStrokeIndex = -1;
                lastDragPos = null;
            }

            // Clear with cooldown to prevent spam
            if (!clearCooldown) {
                clearCooldown = true;
                strokes = [];
                currentStroke = null;
                redrawAllStrokes();
                statStrokes.textContent = '0';
                showToast('✌️ Canvas cleared!');
                setTimeout(() => { clearCooldown = false; }, 1500);
            }

            cursorEl.classList.remove('drawing', 'fist', 'moving');
            gestureIndicator.className = 'gesture-indicator clear';
            gestureText.textContent = '✌️ Clear gesture';

        } else {
            // Stop / idle
            if (appMode === 'draw') {
                if (isDrawing) {
                    endStroke();
                    isDrawing = false;
                }
            } else {
                if (isDragging) {
                    isDragging = false;
                    lastDragPos = null;
                    redrawAllStrokes();
                    showToast('✊ Stroke placed');
                }
                selectedStrokeIndex = -1;
            }

            cursorEl.classList.remove('drawing', 'moving');
            cursorEl.classList.add('fist');
            gestureIndicator.className = 'gesture-indicator idle';
            gestureText.textContent = appMode === 'draw'
                ? '✊ Idle — raise index to draw'
                : '✊ Idle — raise index to grab';
        }

    } else {
        // No hand detected
        cursorEl.classList.remove('active', 'drawing', 'fist', 'moving');
        gestureIndicator.className = 'gesture-indicator';
        gestureText.textContent = 'Waiting for hand…';

        if (isDrawing) {
            endStroke();
            isDrawing = false;
        }
        if (isDragging) {
            isDragging = false;
            lastDragPos = null;
            selectedStrokeIndex = -1;
            redrawAllStrokes();
        }

        posBuffer = [];
    }
}

// Initialize MediaPipe Hands
const hands = new Hands({
    locateFile: (file) => {
        return `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`;
    }
});

hands.setOptions({
    maxNumHands: 1,
    modelComplexity: 1,
    minDetectionConfidence: 0.7,
    minTrackingConfidence: 0.6
});

hands.onResults(onResults);

// ============================================================
// Camera Initialization
// ============================================================

async function initCamera() {
    loadingStatus.textContent = 'Requesting camera access…';

    try {
        const camera = new Camera(videoEl, {
            onFrame: async () => {
                await hands.send({ image: videoEl });
            },
            width: 1280,
            height: 720
        });

        await camera.start();

        loadingStatus.textContent = 'Camera ready! Loading model…';

        // Wait a moment then hide overlay
        setTimeout(() => {
            loadingOverlay.classList.add('hidden');
            resizeCanvases();
        }, 1500);

    } catch (err) {
        console.error('Camera error:', err);
        loadingOverlay.classList.add('hidden');
        noCamera.style.display = 'flex';
    }
}

// ============================================================
// UI Event Handlers
// ============================================================

// --- Color Palette ---
colorPalette.addEventListener('click', (e) => {
    const swatch = e.target.closest('.color-swatch');
    if (!swatch) return;

    document.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('active'));
    swatch.classList.add('active');
    currentColor = swatch.dataset.color;

    // Update cursor color
    cursorEl.style.borderColor = currentColor;
    cursorEl.style.boxShadow = `0 0 15px ${currentColor}40`;
});

// --- Stroke Size ---
strokeSizeEl.addEventListener('input', (e) => {
    strokeSize = parseInt(e.target.value);
    sizeValueEl.textContent = strokeSize;
    cursorEl.style.width = (strokeSize + 12) + 'px';
    cursorEl.style.height = (strokeSize + 12) + 'px';
});

// --- Smoothing ---
smoothingEl.addEventListener('input', (e) => {
    smoothingFactor = parseInt(e.target.value);
    smoothValueEl.textContent = smoothingFactor;
});

// --- Undo ---
btnUndo.addEventListener('click', () => {
    if (strokes.length === 0) {
        showToast('Nothing to undo');
        return;
    }
    selectedStrokeIndex = -1;
    isDragging = false;
    lastDragPos = null;
    strokes.pop();
    redrawAllStrokes();
    statStrokes.textContent = strokes.length;
    showToast('↩️ Stroke undone');
});

// --- Clear ---
btnClear.addEventListener('click', () => {
    if (strokes.length === 0 && !currentStroke) {
        showToast('Canvas is already empty');
        return;
    }
    strokes = [];
    currentStroke = null;
    selectedStrokeIndex = -1;
    isDragging = false;
    lastDragPos = null;
    redrawAllStrokes();
    statStrokes.textContent = '0';
    showToast('🗑️ Canvas cleared');
});

// --- Save ---
btnSave.addEventListener('click', () => {
    // Create a combined canvas with video + drawing
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width  = drawCanvas.width;
    tempCanvas.height = drawCanvas.height;
    const tempCtx = tempCanvas.getContext('2d');

    // Draw black background
    tempCtx.fillStyle = '#0a0a0f';
    tempCtx.fillRect(0, 0, tempCanvas.width, tempCanvas.height);

    // Draw the video frame
    if (mirrorMode) {
        tempCtx.save();
        tempCtx.scale(-1, 1);
        tempCtx.drawImage(videoEl, -tempCanvas.width, 0, tempCanvas.width, tempCanvas.height);
        tempCtx.restore();
    } else {
        tempCtx.drawImage(videoEl, 0, 0, tempCanvas.width, tempCanvas.height);
    }

    // Overlay drawing
    tempCtx.drawImage(drawCanvas, 0, 0);

    // Download
    const link = document.createElement('a');
    link.download = `airdraw-${Date.now()}.png`;
    link.href = tempCanvas.toDataURL('image/png');
    link.click();

    showToast('💾 Drawing saved!');
});

// --- Toggle Hints ---
btnToggleHints.addEventListener('click', () => {
    hintsVisible = !hintsVisible;
    gestureHints.classList.toggle('hidden', !hintsVisible);
});

// --- Toggle Landmarks ---
toggleLandmarks.addEventListener('change', (e) => {
    showLandmarks = e.target.checked;
    if (!showLandmarks) {
        landmarkCtx.clearRect(0, 0, landmarkCanvas.width, landmarkCanvas.height);
    }
});

// --- Toggle Mirror ---
toggleMirror.addEventListener('change', (e) => {
    mirrorMode = e.target.checked;
    videoEl.classList.toggle('no-mirror', !mirrorMode);
});

// --- Mode Toggle ---
const modeDrawBtn = document.getElementById('mode-draw');
const modeMoveBtn = document.getElementById('mode-move');

modeDrawBtn.addEventListener('click', () => {
    appMode = 'draw';
    modeDrawBtn.classList.add('active');
    modeMoveBtn.classList.remove('active');
    isDragging = false;
    selectedStrokeIndex = -1;
    lastDragPos = null;
    redrawAllStrokes();
    showToast('✏️ Draw mode');
});

modeMoveBtn.addEventListener('click', () => {
    appMode = 'move';
    modeMoveBtn.classList.add('active');
    modeDrawBtn.classList.remove('active');
    if (isDrawing) {
        endStroke();
        isDrawing = false;
    }
    showToast('✋ Move mode — grab and drag strokes');
});

// ============================================================
// Toast Notification
// ============================================================

let toastTimeout = null;

function showToast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('show');

    if (toastTimeout) clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
        toastEl.classList.remove('show');
    }, 2000);
}

// ============================================================
// Keyboard Shortcuts
// ============================================================

document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'z') {
        e.preventDefault();
        btnUndo.click();
    }
    if (e.key === 'Delete' || (e.ctrlKey && e.key === 'x')) {
        e.preventDefault();
        btnClear.click();
    }
    if (e.ctrlKey && e.key === 's') {
        e.preventDefault();
        btnSave.click();
    }
});

// ============================================================
// Initialize
// ============================================================

initCamera();
