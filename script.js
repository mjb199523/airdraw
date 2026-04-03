/**
 * AirDraw — Air Writing + Pattern Mode
 * ======================================
 * 2D:  ☝️ Draw | ✊ Stop | ✌️ Clear
 * Pattern: 🤲 Both hands → live pattern | 🤏 Both pinch → stamp
 */

// ============================================================
// DOM
// ============================================================
const videoEl = document.getElementById('webcam');
const drawCanvas = document.getElementById('drawing-canvas');
const patternCanvas = document.getElementById('pattern-canvas');
const landmarkCanvas = document.getElementById('landmark-canvas');
const drawCtx = drawCanvas.getContext('2d');
const patCtx  = patternCanvas.getContext('2d', { willReadFrequently: true });
const lmCtx   = landmarkCanvas.getContext('2d');

const offscreenCanvas = document.createElement('canvas');
const offCtx = offscreenCanvas.getContext('2d');

const cursorEl = document.getElementById('cursor-indicator');
const gestureIndicator = document.getElementById('gesture-indicator');
const gestureText = document.getElementById('gesture-text');
const gestureHints = document.getElementById('gesture-hints');
const gestureHintsPattern = document.getElementById('gesture-hints-pattern');
const loadingOverlay = document.getElementById('loading-overlay');
const loadingStatus = document.getElementById('loading-status');
const noCamera = document.getElementById('no-camera');
const toastEl = document.getElementById('toast');
const colorPalette = document.getElementById('color-palette');
const strokeSizeEl = document.getElementById('stroke-size');
const smoothingEl = document.getElementById('smoothing');
const sizeValueEl = document.getElementById('size-value');
const smoothValueEl = document.getElementById('smooth-value');
const btnUndo = document.getElementById('btn-undo');
const btnClear = document.getElementById('btn-clear');
const btnSave = document.getElementById('btn-save');
const btnToggleHints = document.getElementById('btn-toggle-hints');
const toggleLandmarks = document.getElementById('toggle-landmarks');
const toggleMirror = document.getElementById('toggle-mirror');
const statStrokes = document.getElementById('stat-strokes');
const statStrokesLabel = document.getElementById('stat-strokes-label');
const statFps = document.getElementById('stat-fps');
const trailEl = document.getElementById('trail-length');
const trailValEl = document.getElementById('trail-value');
const glowEl = document.getElementById('glow-intensity');
const glowValEl = document.getElementById('glow-value');

// ============================================================
// State
// ============================================================
let currentColor = '#00f5d4';
let strokeSize = 4;
let smoothingFactor = 5;
let showLandmarks = true;
let mirrorMode = true;
let isDrawing = false;
let hintsVisible = true;
let strokes = [];
let currentStroke = null;
let posBuffer = [];
let frameCount = 0;
let lastFpsUpdate = performance.now();
let clearCooldown = false;
let appMode = 'draw'; // 'draw' | 'move' | 'pattern'
let selectedStrokeIndex = -1;
let isDragging = false;
let lastDragPos = null;

// Pattern state
let patternType = 'web';
let trailAlpha = 0.3;   // 0 = no trail, higher = more trail
let glowAmount = 15;
let particles = [];      // For energy pattern
let stampCooldown = false;
let stampCount = 0;
let time = 0;           // Animation time

// ============================================================
// Canvas Sizing
// ============================================================
function resizeCanvases() {
    const area = document.getElementById('canvas-area');
    const w = area.clientWidth, h = area.clientHeight;
    drawCanvas.width = w; drawCanvas.height = h;
    patternCanvas.width = w; patternCanvas.height = h;
    landmarkCanvas.width = w; landmarkCanvas.height = h;
    offscreenCanvas.width = w; offscreenCanvas.height = h;
    redrawAllStrokes();
}
window.addEventListener('resize', resizeCanvases);

// ============================================================
// Drawing Functions (2D — unchanged)
// ============================================================
function redrawAllStrokes() {
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    for (const s of strokes) drawStroke(s);
}
function drawStroke(stroke) {
    if (stroke.points.length < 2) return;
    drawCtx.beginPath(); drawCtx.strokeStyle = stroke.color;
    drawCtx.lineWidth = stroke.size; drawCtx.lineCap = 'round'; drawCtx.lineJoin = 'round'; drawCtx.globalAlpha = 0.9;
    drawCtx.moveTo(stroke.points[0].x, stroke.points[0].y);
    for (let i = 1; i < stroke.points.length - 1; i++) {
        const c = stroke.points[i], n = stroke.points[i+1];
        drawCtx.quadraticCurveTo(c.x, c.y, (c.x+n.x)/2, (c.y+n.y)/2);
    }
    drawCtx.lineTo(stroke.points.at(-1).x, stroke.points.at(-1).y);
    drawCtx.stroke(); drawCtx.globalAlpha = 1;
}
function addDrawPoint(x, y) {
    if (!currentStroke) { currentStroke = { color: currentColor, size: strokeSize, points: [{x,y}] }; return; }
    currentStroke.points.push({x,y});
    const pts = currentStroke.points;
    if (pts.length >= 3) {
        const i = pts.length-2, c = pts[i], n = pts[i+1], p = pts[i-1];
        drawCtx.beginPath(); drawCtx.strokeStyle = currentStroke.color;
        drawCtx.lineWidth = currentStroke.size; drawCtx.lineCap = 'round'; drawCtx.globalAlpha = 0.9;
        drawCtx.moveTo((p.x+c.x)/2, (p.y+c.y)/2);
        drawCtx.quadraticCurveTo(c.x, c.y, (c.x+n.x)/2, (c.y+n.y)/2);
        drawCtx.stroke(); drawCtx.globalAlpha = 1;
    }
}
function endStroke() {
    if (currentStroke && currentStroke.points.length > 1) { strokes.push(currentStroke); statStrokes.textContent = strokes.length; }
    currentStroke = null;
}

// ============================================================
// Gesture Detection
// ============================================================
function isFingerUp(lm, tip, pip) {
    const t = lm[tip], p = lm[pip], w = lm[0];
    return Math.hypot(t.x-w.x, t.y-w.y) > Math.hypot(p.x-w.x, p.y-w.y);
}
function isThumbUp(lm) {
    return Math.hypot(lm[4].x-lm[0].x, lm[4].y-lm[0].y) > Math.hypot(lm[3].x-lm[0].x, lm[3].y-lm[0].y);
}
function detectGesture(lm) {
    const idx = isFingerUp(lm,8,6), mid = isFingerUp(lm,12,10), ring = isFingerUp(lm,16,14), pink = isFingerUp(lm,20,18), thumb = isThumbUp(lm);
    if (idx && mid && !ring && !pink) return 'clear';
    if (idx && !mid && !ring && !pink) return 'draw';
    if (!idx && !mid && !ring && !pink && !thumb) return 'stop';
    return 'stop';
}
function isPinching(lm) {
    return Math.hypot(lm[4].x - lm[8].x, lm[4].y - lm[8].y) < 0.07;
}

// ============================================================
// Smoothing
// ============================================================
function smoothPosition(x, y) {
    posBuffer.push({x,y});
    if (posBuffer.length > Math.max(2, smoothingFactor)) posBuffer.shift();
    let sx=0,sy=0,tw=0;
    for (let i=0; i<posBuffer.length; i++) { const w=i+1; sx+=posBuffer[i].x*w; sy+=posBuffer[i].y*w; tw+=w; }
    return { x: sx/tw, y: sy/tw };
}

// ============================================================
// Move Mode Helpers
// ============================================================
function findStrokeAt(x, y) {
    let best=-1, bestD=100;
    for (let i=strokes.length-1; i>=0; i--) for (const p of strokes[i].points) { const d=Math.hypot(p.x-x,p.y-y); if(d<bestD){bestD=d;best=i;} }
    return best;
}
function moveStroke(i, dx, dy) { for (const p of strokes[i].points) { p.x+=dx; p.y+=dy; } }
function drawSelectionBox(i) {
    if (i<0||i>=strokes.length) return; const s=strokes[i]; if(s.points.length<2) return;
    let x1=Infinity,y1=Infinity,x2=-Infinity,y2=-Infinity;
    for (const p of s.points) { x1=Math.min(x1,p.x); y1=Math.min(y1,p.y); x2=Math.max(x2,p.x); y2=Math.max(y2,p.y); }
    x1-=18;y1-=18;x2+=18;y2+=18;
    drawCtx.save(); drawCtx.strokeStyle='rgba(67,97,238,.8)'; drawCtx.lineWidth=2; drawCtx.setLineDash([8,5]);
    drawCtx.shadowColor='rgba(67,97,238,.5)'; drawCtx.shadowBlur=14;
    drawCtx.strokeRect(x1,y1,x2-x1,y2-y1); drawCtx.restore();
}

// ============================================================
// Landmark Rendering
// ============================================================
const CONNS = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[0,9],[9,10],[10,11],[11,12],[0,13],[13,14],[14,15],[15,16],[0,17],[17,18],[18,19],[19,20],[5,9],[9,13],[13,17]];
const HCOLS = [
    { c:'rgba(0,245,212,.3)', t:'rgba(0,245,212,.9)', d:'rgba(255,255,255,.5)' },
    { c:'rgba(247,37,133,.3)', t:'rgba(247,37,133,.9)', d:'rgba(255,200,200,.5)' }
];
function drawHand(lm, ci) {
    if (!showLandmarks) return;
    const w=landmarkCanvas.width, h=landmarkCanvas.height, col=HCOLS[ci%2];
    lmCtx.strokeStyle=col.c; lmCtx.lineWidth=2;
    for (const [a,b] of CONNS) {
        const ax=mirrorMode?(1-lm[a].x)*w:lm[a].x*w, ay=lm[a].y*h, bx=mirrorMode?(1-lm[b].x)*w:lm[b].x*w, by=lm[b].y*h;
        lmCtx.beginPath(); lmCtx.moveTo(ax,ay); lmCtx.lineTo(bx,by); lmCtx.stroke();
    }
    for (let i=0;i<lm.length;i++) {
        const lx=mirrorMode?(1-lm[i].x)*w:lm[i].x*w, ly=lm[i].y*h;
        lmCtx.beginPath(); lmCtx.arc(lx,ly,(i===8||i===4)?6:3,0,Math.PI*2);
        lmCtx.fillStyle=(i===8||i===4)?col.t:col.d; lmCtx.fill();
    }
}

// ============================================================
// Pattern Rendering — The Magic ✨
// ============================================================
// Convert landmark to canvas coords
function lmToCanvas(lm, idx) {
    const w = patternCanvas.width, h = patternCanvas.height;
    const x = mirrorMode ? (1 - lm[idx].x) * w : lm[idx].x * w;
    const y = lm[idx].y * h;
    return { x, y };
}

const TIPS = [4, 8, 12, 16, 20]; // fingertip indices
const JOINTS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
const PAT_COLORS = ['#00f5d4','#f72585','#7209b7','#4361ee','#4cc9f0','#f8961e','#06d6a0'];

function renderPattern(lm0, lm1) {
    const w = patternCanvas.width, h = patternCanvas.height;
    // Clear the canvas every frame to ensure perfect transparency for the webcam
    patCtx.clearRect(0, 0, w, h);

    // Standard blending for bold, ink-like dark strokes
    patCtx.globalCompositeOperation = 'source-over';

    time += 0.02;

    switch (patternType) {
        case 'web': renderWeb(lm0, lm1); break;
        case 'strings': renderStrings(lm0, lm1); break;
        case 'energy': renderEnergy(lm0, lm1); break;
        case 'aurora': renderAurora(lm0, lm1); break;
        case 'constellation': renderConstellation(lm0, lm1); break;
        case 'cube': renderCube(lm0, lm1); break;
    }
    patCtx.restore();
}

// --- WEB: All fingertips to all fingertips ---
function renderWeb(lm0, lm1) {
    const tips0 = TIPS.map(i => lmToCanvas(lm0, i));
    const tips1 = TIPS.map(i => lmToCanvas(lm1, i));
    for (let i = 0; i < 5; i++) {
        const a = tips0[i];
        for (let j = 0; j < 5; j++) {
            const b = tips1[j];
            const dist = Math.hypot(a.x-b.x, a.y-b.y);
            if (dist > 800) continue; // Skip far lines
            
            const alpha = Math.max(0.08, 1 - dist/800);
            const hue = ((i*72 + j*36 + time*50) % 360);
            
            // Maximum visibility: 100% opacity, pure vibrant color, extra thick
            patCtx.strokeStyle = `hsl(${hue}, 100%, 55%)`;
            patCtx.lineWidth = 8;
            patCtx.beginPath(); patCtx.moveTo(a.x, a.y); patCtx.lineTo(b.x, b.y); patCtx.stroke();
        }
    }
    // Finger dots
    patCtx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 5; i++) {
        let p = tips0[i];
        let hue = (i * 36 + time * 30) % 360;
        patCtx.fillStyle = '#FFF'; // Pure white pops against anything
        patCtx.strokeStyle = `hsl(${hue}, 100%, 50%)`;
        patCtx.lineWidth = 4;
        patCtx.beginPath(); patCtx.arc(p.x, p.y, 10, 0, Math.PI*2); patCtx.fill(); patCtx.stroke();
        
        p = tips1[i];
        hue = ((i+5) * 36 + time * 30) % 360;
        patCtx.fillStyle = '#FFF';
        patCtx.strokeStyle = `hsl(${hue}, 100%, 50%)`;
        patCtx.lineWidth = 4;
        patCtx.beginPath(); patCtx.arc(p.x, p.y, 10, 0, Math.PI*2); patCtx.fill(); patCtx.stroke();
    }
}

// --- STRINGS: Corresponding fingers connected with curves ---
function renderStrings(lm0, lm1) {
    for (let i = 0; i < 5; i++) {
        const a = lmToCanvas(lm0, TIPS[i]);
        const b = lmToCanvas(lm1, TIPS[i]);
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2 - 40 * Math.sin(time * 2 + i);
        const hue = (i * 72 + time * 40) % 360;
        // Draw multiple offset strings for richness
        for (let off = -2; off <= 2; off++) {
            const offy = off * 8;
            const alpha = 1 - Math.abs(off) * 0.25;
            patCtx.strokeStyle = `hsl(${hue + off*15}, 100%, 50%)`;
            patCtx.lineWidth = Math.max(4, 10 - Math.abs(off)*2);
            patCtx.beginPath();
            patCtx.moveTo(a.x, a.y);
            patCtx.quadraticCurveTo(mx, my + offy, b.x, b.y);
            patCtx.stroke();
        }
        // Vibration dots along the string
        for (let t = 0; t <= 1; t += 0.1) {
            const px = (1-t)*(1-t)*a.x + 2*(1-t)*t*mx + t*t*b.x;
            const py = (1-t)*(1-t)*a.y + 2*(1-t)*t*my + t*t*b.y;
            const sz = 6 + Math.sin(time*5 + t*10 + i) * 3;
            patCtx.fillStyle = '#FFF';
            patCtx.beginPath(); patCtx.arc(px, py, sz, 0, Math.PI*2); patCtx.fill();
        }
    }
}

// --- ENERGY: Particle stream between hands ---
function renderEnergy(lm0, lm1) {
    const c0 = lmToCanvas(lm0, 9), c1 = lmToCanvas(lm1, 9); // palm centers
    const dist = Math.hypot(c0.x-c1.x, c0.y-c1.y);

    // Spawn particles
    const spawnRate = Math.max(1, Math.floor(8 - dist/150));
    for (let s = 0; s < spawnRate; s++) {
        if (particles.length < 300) {
            const fromLeft = Math.random() > 0.5;
            const src = fromLeft ? c0 : c1;
            const tgt = fromLeft ? c1 : c0;
            particles.push({
                x: src.x + (Math.random()-0.5)*20,
                y: src.y + (Math.random()-0.5)*20,
                tx: tgt.x, ty: tgt.y, t: 0,
                speed: 0.008 + Math.random() * 0.015,
                hue: (Math.random()*360)|0,
                size: 1.5 + Math.random()*3,
                sway: (Math.random()-0.5)*60
            });
        }
    }

    // Update & draw
    for (let i = particles.length-1; i >= 0; i--) {
        const p = particles[i];
        p.tx = (p.tx * 0.95) + ((p.t < 0.5 ? c1 : c0).x * 0.05); // lazy follow
        p.ty = (p.ty * 0.95) + ((p.t < 0.5 ? c1 : c0).y * 0.05);
        p.t += p.speed;
        if (p.t >= 1) { particles.splice(i, 1); continue; }
        const mx = (p.x + p.tx) / 2, my = (p.y + p.ty) / 2 + p.sway * Math.sin(p.t * Math.PI);
        const t = p.t;
        const px = (1-t)*(1-t)*p.x + 2*(1-t)*t*mx + t*t*p.tx;
        const py = (1-t)*(1-t)*p.y + 2*(1-t)*t*my + t*t*p.ty;
        const particleAlpha = Math.sin(t * Math.PI);
        patCtx.fillStyle = `hsl(${p.hue}, 100%, 55%)`; // vibrant solid particles
        patCtx.beginPath(); patCtx.arc(px, py, (p.size * particleAlpha + 2) * 2.5, 0, Math.PI*2); patCtx.fill();
    }

    // Core beam
    const grad = patCtx.createLinearGradient(c0.x, c0.y, c1.x, c1.y);
    grad.addColorStop(0, `hsl(${(time*80)%360}, 100%, 50%)`);
    grad.addColorStop(0.5, `hsl(${(time*80+120)%360}, 100%, 60%)`);
    grad.addColorStop(1, `hsl(${(time*80+240)%360}, 100%, 50%)`);
    patCtx.strokeStyle = grad; patCtx.lineWidth = 15 + Math.sin(time*3)*5;
    patCtx.beginPath(); patCtx.moveTo(c0.x, c0.y); patCtx.lineTo(c1.x, c1.y); patCtx.stroke();

    // Intense solid orbs at hand centers
    [c0, c1].forEach((c, idx) => {
        const r = 25 + Math.sin(time*4+idx*3)*6;
        patCtx.fillStyle = `hsl(${(time*60+idx*180)%360}, 100%, 55%)`;
        patCtx.beginPath(); patCtx.arc(c.x, c.y, r, 0, Math.PI*2); patCtx.fill();
        patCtx.fillStyle = '#FFF'; 
        patCtx.beginPath(); patCtx.arc(c.x, c.y, r * 0.4, 0, Math.PI*2); patCtx.fill();
    });
}

// --- AURORA: Flowing wave ribbons ---
function renderAurora(lm0, lm1) {
    const n = 8; // number of ribbons
    for (let r = 0; r < n; r++) {
        const frac = r / n;
        const idx0 = JOINTS[Math.floor(frac * 20)];
        const idx1 = JOINTS[Math.floor(frac * 20)];
        const a = lmToCanvas(lm0, idx0), b = lmToCanvas(lm1, idx1);
        const hue = (frac * 360 + time * 50) % 360;
        patCtx.strokeStyle = `hsl(${hue}, 100%, 55%)`; // Pure bold ribbons
        patCtx.lineWidth = 15;
        patCtx.beginPath();
        patCtx.moveTo(a.x, a.y);
        const steps = 30;
        for (let s = 1; s <= steps; s++) {
            const t = s / steps;
            const x = a.x + (b.x - a.x) * t;
            const y = a.y + (b.y - a.y) * t + Math.sin(t * Math.PI * 3 + time * 3 + r * 0.7) * (30 + r * 8);
            patCtx.lineTo(x, y);
        }
        patCtx.stroke();
    }
    // Sparkle dots
    for (let i = 0; i < 21; i++) {
        const p0 = lmToCanvas(lm0, i), p1 = lmToCanvas(lm1, i);
        const t = (Math.sin(time * 2 + i * 0.5) + 1) / 2;
        const x = p0.x + (p1.x - p0.x) * t;
        const y = p0.y + (p1.y - p0.y) * t + Math.sin(time * 4 + i) * 15;
        const hue = (i * 17 + time * 60) % 360;
        patCtx.fillStyle = '#FFF'; // white bodies
        patCtx.strokeStyle = `hsl(${hue}, 100%, 50%)`; // colored borders
        patCtx.lineWidth = 5;
        patCtx.beginPath(); patCtx.arc(x, y, 6 + Math.sin(time*5+i)*2, 0, Math.PI*2); patCtx.fill(); patCtx.stroke();
    }
}

// --- CONSTELLATION: Star map with twinkling ---
function renderConstellation(lm0, lm1) {
    const pts0 = JOINTS.map(i => lmToCanvas(lm0, i));
    const pts1 = JOINTS.map(i => lmToCanvas(lm1, i));
    // Connect matching joints
    for (let i = 0; i < 21; i++) {
        const a = pts0[i], b = pts1[i];
        const dist = Math.hypot(a.x-b.x, a.y-b.y);
        const alpha = Math.max(0.05, 1 - dist/600);
        const hue = (i * 17 + time * 20) % 360;
        patCtx.strokeStyle = `hsl(${hue}, 100%, 55%)`; // No transparency
        patCtx.lineWidth = 5;
        patCtx.beginPath(); patCtx.moveTo(a.x, a.y); patCtx.lineTo(b.x, b.y); patCtx.stroke();
    }
    // Cross connections (thumb to index of other hand etc.)
    const crossPairs = [[4,8],[8,12],[12,16],[16,20],[20,4],[0,0],[5,5],[9,9],[13,13],[17,17]];
    for (const [ai, bi] of crossPairs) {
        const a = pts0[ai], b = pts1[bi];
        const hue = ((ai+bi)*15 + time*25) % 360;
        patCtx.strokeStyle = `hsl(${hue}, 100%, 60%)`;
        patCtx.lineWidth = 4;
        patCtx.beginPath(); patCtx.moveTo(a.x, a.y); patCtx.lineTo(b.x, b.y); patCtx.stroke();
    }
    // Star points
    const allPts = [...pts0, ...pts1];
    allPts.forEach((p, i) => {
        const twinkle = 0.5 + Math.sin(time * 3 + i * 1.3) * 0.5;
        const sz = (TIPS.includes(i % 21) ? 12 : 7) * twinkle;
        const hue = (i * 8.5 + time * 30) % 360;
        // 4-point star solid
        patCtx.fillStyle = `hsl(${hue}, 100%, 55%)`; 
        patCtx.beginPath();
        for (let r = 0; r < 4; r++) {
            const angle = (r / 4) * Math.PI * 2 + time;
            patCtx.moveTo(p.x, p.y);
            patCtx.lineTo(p.x + Math.cos(angle) * sz, p.y + Math.sin(angle) * sz);
        }
        patCtx.stroke();
        patCtx.fillStyle = '#FFF';
        patCtx.beginPath(); patCtx.arc(p.x, p.y, sz * 0.5, 0, Math.PI*2); patCtx.fill();
    });
}

// --- CUBE: 3D Wireframe Cube manipulated by two hands ---
function renderCube(lm0, lm1) {
    // 1. Calculate center and dimensions from hands
    const c0 = lmToCanvas(lm0, 9); // middle finger joint
    const c1 = lmToCanvas(lm1, 9);
    const center = { x: (c0.x + c1.x)/2, y: (c0.y + c1.y)/2 };
    
    // Distance controls scale - reduced so it fits beautifully between hands
    const dist = Math.hypot(c0.x - c1.x, c0.y - c1.y);
    const scale = Math.max(30, dist * 0.15);
    
    // Angles control rotation
    const angleZ = Math.atan2(c1.y - c0.y, c1.x - c0.x);
    const angleX = time * 2; 
    const angleY = time * 1.5;

    // Standard 3D cube vertices (-1 to 1)
    const vertices = [
        [-1, -1, -1], [ 1, -1, -1], [ 1,  1, -1], [-1,  1, -1], // Front
        [-1, -1,  1], [ 1, -1,  1], [ 1,  1,  1], [-1,  1,  1]  // Back
    ];

    // Edges connecting vertices
    const edges = [
        [0,1], [1,2], [2,3], [3,0], // Front
        [4,5], [5,6], [6,7], [7,4], // Back
        [0,4], [1,5], [2,6], [3,7]  // Connectors
    ];

    // 2. Rotate & Project Vertices
    const projected = [];
    const focalLength = 800;

    for (let v of vertices) {
        let [x, y, z] = v;

        // Scale
        x *= scale; y *= scale; z *= scale;

        // Rotate X
        let cosX = Math.cos(angleX), sinX = Math.sin(angleX);
        let y1 = y * cosX - z * sinX;
        let z1 = y * sinX + z * cosX;
        y = y1; z = z1;

        // Rotate Y
        let cosY = Math.cos(angleY), sinY = Math.sin(angleY);
        let x2 = x * cosY + z * sinY;
        let z2 = -x * sinY + z * cosY;
        x = x2; z = z2;

        // Rotate Z (driven naturally by hand angle)
        let cosZ = Math.cos(angleZ), sinZ = Math.sin(angleZ);
        let x3 = x * cosZ - y * sinZ;
        let y3 = x * sinZ + y * cosZ;
        x = x3; y = y3;

        // Project
        const zBuffer = focalLength + z;
        const projScale = zBuffer > 0 ? focalLength / zBuffer : 0.01;
        
        projected.push({
            x: center.x + x * projScale,
            y: center.y + y * projScale,
            z: z
        });
    }

    // 3. Draw Edges
    for (let e of edges) {
        const p1 = projected[e[0]];
        const p2 = projected[e[1]];
        
        // Depth-based color mapping
        const depth = (p1.z + p2.z) / 2;
        const normalizedZ = Math.max(0, Math.min(1, (depth + scale) / (scale * 2)));
        
        const hue = (time * 60 + normalizedZ * 120) % 360;
        patCtx.strokeStyle = `hsl(${hue}, 100%, 55%)`; // Vibrant neon edge
        patCtx.lineWidth = 2 + normalizedZ * 4; // Perspective thickness
        
        patCtx.beginPath();
        patCtx.moveTo(p1.x, p1.y);
        patCtx.lineTo(p2.x, p2.y);
        patCtx.stroke();
    }
    
    // Draw vertex joints
    for (let p of projected) {
        patCtx.fillStyle = '#FFF';
        patCtx.beginPath();
        patCtx.arc(p.x, p.y, Math.max(2, 4 + (p.z/scale)*2), 0, Math.PI*2);
        patCtx.fill();
    }
    
    // Draw connection tethers right back to the hands
    patCtx.strokeStyle = 'hsl(180, 100%, 60%)';
    patCtx.lineWidth = 3;
    patCtx.setLineDash([8, 8]);
    patCtx.beginPath(); patCtx.moveTo(c0.x, c0.y); patCtx.lineTo(center.x, center.y); patCtx.stroke();
    patCtx.beginPath(); patCtx.moveTo(c1.x, c1.y); patCtx.lineTo(center.x, center.y); patCtx.stroke();
    patCtx.setLineDash([]);
}

// Stamp current pattern onto drawing canvas
function stampPattern() {
    drawCtx.drawImage(patternCanvas, 0, 0);
    stampCount++;
    statStrokes.textContent = stampCount;
}

// ============================================================
// Results Handler
// ============================================================
function onResults(results) {
    frameCount++;
    const now = performance.now();
    if (now - lastFpsUpdate >= 1000) { statFps.textContent = frameCount; frameCount = 0; lastFpsUpdate = now; }

    const w = drawCanvas.width, h = drawCanvas.height;
    lmCtx.clearRect(0, 0, w, h);

    if (appMode === 'pattern') {
        handlePatternMode(results);
        return;
    }

    // --- 2D modes ---
    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
        const lm = results.multiHandLandmarks[0];
        drawHand(lm, 0);
        const rawX = lm[8].x, rawY = lm[8].y;
        const tipX = mirrorMode ? (1-rawX)*w : rawX*w, tipY = rawY*h;
        const sm = smoothPosition(tipX, tipY);
        cursorEl.style.left = sm.x+'px'; cursorEl.style.top = sm.y+'px';
        cursorEl.classList.add('active');
        const gest = detectGesture(lm);
        if (gest === 'draw') {
            if (appMode === 'draw') {
                if (!isDrawing) { isDrawing = true; posBuffer = [{x:sm.x,y:sm.y}]; }
                addDrawPoint(sm.x, sm.y);
                cursorEl.className = 'cursor-indicator active drawing';
                gestureIndicator.className = 'gesture-indicator drawing';
                gestureText.textContent = '☝️ Drawing…';
            } else {
                if (!isDragging) {
                    const idx = findStrokeAt(sm.x, sm.y);
                    if (idx>=0) { selectedStrokeIndex=idx; isDragging=true; lastDragPos={x:sm.x,y:sm.y}; showToast('✋ Grabbed stroke'); }
                    if (selectedStrokeIndex>=0) { redrawAllStrokes(); drawSelectionBox(selectedStrokeIndex); }
                } else {
                    moveStroke(selectedStrokeIndex, sm.x-lastDragPos.x, sm.y-lastDragPos.y);
                    lastDragPos={x:sm.x,y:sm.y}; redrawAllStrokes(); drawSelectionBox(selectedStrokeIndex);
                }
                cursorEl.className = 'cursor-indicator active moving';
                gestureIndicator.className = 'gesture-indicator moving';
                gestureText.textContent = isDragging ? '✋ Moving…' : '☝️ Point at stroke';
            }
        } else if (gest === 'clear') {
            if (isDrawing) { endStroke(); isDrawing=false; }
            if (isDragging) { isDragging=false; selectedStrokeIndex=-1; }
            if (!clearCooldown) {
                clearCooldown=true; strokes=[]; currentStroke=null; redrawAllStrokes(); statStrokes.textContent='0';
                showToast('✌️ Cleared!'); setTimeout(()=>{clearCooldown=false;},1500);
            }
            cursorEl.className='cursor-indicator active'; gestureIndicator.className='gesture-indicator clear'; gestureText.textContent='✌️ Clear';
        } else {
            if (appMode==='draw') { if(isDrawing){endStroke();isDrawing=false;} }
            else { if(isDragging){isDragging=false;lastDragPos=null;redrawAllStrokes();showToast('✊ Placed');} selectedStrokeIndex=-1; }
            cursorEl.className='cursor-indicator active fist'; gestureIndicator.className='gesture-indicator idle';
            gestureText.textContent = appMode==='draw' ? '✊ Raise index to draw' : '✊ Raise index to grab';
        }
    } else {
        cursorEl.classList.remove('active','drawing','fist','moving');
        gestureIndicator.className='gesture-indicator'; gestureText.textContent='Waiting for hand…';
        if(isDrawing){endStroke();isDrawing=false;} if(isDragging){isDragging=false;selectedStrokeIndex=-1;redrawAllStrokes();}
        posBuffer=[];
    }
}

// ============================================================
// Pattern Mode Handler
// ============================================================
function handlePatternMode(results) {
    const hands = results.multiHandLandmarks;
    if (!hands || hands.length === 0) {
        patCtx.clearRect(0, 0, patternCanvas.width, patternCanvas.height);
        gestureIndicator.className='gesture-indicator pattern-idle';
        gestureText.textContent='✨ Show both hands to create patterns';
        cursorEl.classList.remove('active');
        particles = [];
        return;
    }

    // Draw landmarks
    for (let i=0; i<hands.length; i++) drawHand(hands[i], i);

    if (hands.length >= 2) {
        const lm0 = hands[0], lm1 = hands[1];
        // Render live pattern
        renderPattern(lm0, lm1);

        // Check for stamp gesture (both hands pinching)
        const pinch0 = isPinching(lm0), pinch1 = isPinching(lm1);
        if (pinch0 && pinch1) {
            if (!stampCooldown) {
                stampCooldown = true;
                stampPattern();
                showToast('🎨 Pattern stamped!');
                setTimeout(() => { stampCooldown = false; }, 1000);
            }
            gestureIndicator.className = 'gesture-indicator pattern-stamp';
            gestureText.textContent = '🤏 Stamping pattern!';
        } else {
            gestureIndicator.className = 'gesture-indicator pattern-active';
            gestureText.textContent = '✨ Playing with pattern — pinch both to stamp!';
        }
    } else {
        // Single hand — show waiting state
        gestureIndicator.className = 'gesture-indicator pattern-idle';
        gestureText.textContent = '✨ Show your other hand too!';
        patCtx.clearRect(0, 0, patternCanvas.width, patternCanvas.height);
    }
}

// ============================================================
// MediaPipe Setup
// ============================================================
const hands = new Hands({ locateFile: f => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${f}` });
hands.setOptions({ maxNumHands: 2, modelComplexity: 1, minDetectionConfidence: 0.7, minTrackingConfidence: 0.6 });
hands.onResults(onResults);

async function initCamera() {
    loadingStatus.textContent = 'Requesting camera…';
    try {
        const cam = new Camera(videoEl, { onFrame: async()=>{ await hands.send({image:videoEl}); }, width:1280, height:720 });
        await cam.start();
        loadingStatus.textContent = 'Camera ready!';
        setTimeout(()=>{ loadingOverlay.classList.add('hidden'); resizeCanvases(); }, 1500);
    } catch(e) { console.error(e); loadingOverlay.classList.add('hidden'); noCamera.style.display='flex'; }
}

// ============================================================
// UI Handlers
// ============================================================
colorPalette.addEventListener('click', e => {
    const s=e.target.closest('.color-swatch'); if(!s)return;
    colorPalette.querySelectorAll('.color-swatch').forEach(x=>x.classList.remove('active'));
    s.classList.add('active'); currentColor=s.dataset.color;
    cursorEl.style.borderColor=currentColor;
});
strokeSizeEl.addEventListener('input', e => { strokeSize=+e.target.value; sizeValueEl.textContent=strokeSize; });
smoothingEl.addEventListener('input', e => { smoothingFactor=+e.target.value; smoothValueEl.textContent=smoothingFactor; });
trailEl.addEventListener('input', e => { trailAlpha=+e.target.value/100; trailValEl.textContent=e.target.value; });
glowEl.addEventListener('input', e => { glowAmount=+e.target.value; glowValEl.textContent=e.target.value; });

// Pattern selector
document.getElementById('pattern-selector').addEventListener('click', e => {
    const btn = e.target.closest('.pattern-btn'); if(!btn)return;
    document.querySelectorAll('.pattern-btn').forEach(b=>b.classList.remove('active'));
    btn.classList.add('active'); patternType=btn.dataset.pattern;
    particles=[]; // reset particles on switch
    showToast(`✨ Pattern: ${btn.textContent.trim()}`);
});

btnUndo.addEventListener('click', () => {
    if (appMode==='pattern') {
        if(stampCount===0){showToast('Nothing to undo');return;}
        // Can't undo individual stamps easily, clear all
        drawCtx.clearRect(0,0,drawCanvas.width,drawCanvas.height); stampCount=0;
        statStrokes.textContent='0'; showToast('↩️ Stamps cleared');
    } else {
        if(!strokes.length){showToast('Nothing to undo');return;}
        selectedStrokeIndex=-1;isDragging=false; strokes.pop(); redrawAllStrokes();
        statStrokes.textContent=strokes.length; showToast('↩️ Undone');
    }
});
btnClear.addEventListener('click', () => {
    if (appMode==='pattern') {
        drawCtx.clearRect(0,0,drawCanvas.width,drawCanvas.height);
        patCtx.clearRect(0,0,patternCanvas.width,patternCanvas.height);
        stampCount=0; particles=[]; statStrokes.textContent='0'; showToast('🗑️ Cleared');
    } else {
        if(!strokes.length&&!currentStroke){showToast('Already empty');return;}
        strokes=[];currentStroke=null;selectedStrokeIndex=-1;isDragging=false;
        redrawAllStrokes();statStrokes.textContent='0';showToast('🗑️ Cleared');
    }
});
btnSave.addEventListener('click', () => {
    const tc=document.createElement('canvas'); tc.width=drawCanvas.width; tc.height=drawCanvas.height;
    const tx=tc.getContext('2d');
    tx.fillStyle='#0a0a0f'; tx.fillRect(0,0,tc.width,tc.height);
    if(mirrorMode){tx.save();tx.scale(-1,1);tx.drawImage(videoEl,-tc.width,0,tc.width,tc.height);tx.restore();}
    else tx.drawImage(videoEl,0,0,tc.width,tc.height);
    tx.drawImage(drawCanvas,0,0);
    if(appMode==='pattern') tx.drawImage(patternCanvas,0,0);
    const lnk=document.createElement('a'); lnk.download=`airdraw-${Date.now()}.png`; lnk.href=tc.toDataURL('image/png'); lnk.click();
    showToast('💾 Saved!');
});
btnToggleHints.addEventListener('click', () => {
    hintsVisible=!hintsVisible;
    gestureHints.classList.toggle('hidden', !hintsVisible || appMode==='pattern');
    gestureHintsPattern.classList.toggle('hidden', !hintsVisible || appMode!=='pattern');
});
toggleLandmarks.addEventListener('change', e => { showLandmarks=e.target.checked; if(!showLandmarks) lmCtx.clearRect(0,0,landmarkCanvas.width,landmarkCanvas.height); });
toggleMirror.addEventListener('change', e => { mirrorMode=e.target.checked; videoEl.classList.toggle('no-mirror',!mirrorMode); });

// Mode switching
const modeDrawBtn = document.getElementById('mode-draw');
const modeMoveBtn = document.getElementById('mode-move');
const modePatternBtn = document.getElementById('mode-pattern');

function activateMode(mode) {
    appMode = mode;
    [modeDrawBtn,modeMoveBtn,modePatternBtn].forEach(b=>b.classList.remove('active'));
    document.body.classList.remove('mode-pattern');
    if(mode==='draw') { modeDrawBtn.classList.add('active'); isDragging=false;selectedStrokeIndex=-1;redrawAllStrokes(); }
    if(mode==='move') { modeMoveBtn.classList.add('active'); if(isDrawing){endStroke();isDrawing=false;} }
    if(mode==='pattern') {
        modePatternBtn.classList.add('active');
        document.body.classList.add('mode-pattern');
        if(isDrawing){endStroke();isDrawing=false;} isDragging=false;selectedStrokeIndex=-1;
        statStrokesLabel.textContent='Stamps'; statStrokes.textContent=stampCount;
        particles=[];
    } else {
        statStrokesLabel.textContent='Strokes'; statStrokes.textContent=strokes.length;
        patCtx.clearRect(0,0,patternCanvas.width,patternCanvas.height);
    }
    gestureHints.classList.toggle('hidden', !hintsVisible || mode==='pattern');
    gestureHintsPattern.classList.toggle('hidden', !hintsVisible || mode!=='pattern');
}
modeDrawBtn.addEventListener('click', ()=>{ activateMode('draw'); showToast('✏️ Draw mode'); });
modeMoveBtn.addEventListener('click', ()=>{ activateMode('move'); showToast('✋ Move mode'); });
modePatternBtn.addEventListener('click', ()=>{ activateMode('pattern'); showToast('✨ Pattern mode — use both hands!'); });

// Toast
let toastTimeout=null;
function showToast(msg) { toastEl.textContent=msg; toastEl.classList.add('show'); if(toastTimeout)clearTimeout(toastTimeout); toastTimeout=setTimeout(()=>toastEl.classList.remove('show'),2000); }

// Keyboard
document.addEventListener('keydown', e => {
    if(e.ctrlKey&&e.key==='z'){e.preventDefault();btnUndo.click();}
    if(e.key==='Delete'||(e.ctrlKey&&e.key==='x')){e.preventDefault();btnClear.click();}
    if(e.ctrlKey&&e.key==='s'){e.preventDefault();btnSave.click();}
});

// Init
initCamera();
