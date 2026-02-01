// SOL PULSE - Minimal Graph Pulse
// Dot leads, line trails behind showing price history in smooth organic style

const canvas = document.getElementById('pulse');
const ctx = canvas.getContext('2d');
const changeEl = document.getElementById('change');
const statusEl = document.getElementById('status');

// ═══════════════════════════════════════════════════════════════════════════
// CONFIG
// ═══════════════════════════════════════════════════════════════════════════

const CONFIG = {
  lineColor: '#4ADE80',
  lineColorNegative: '#EF4444',
  lineWidth: 3,
  dotRadius: 12,
  dotGlow: 30,
  maxPoints: 300,           // Number of points in the trailing line
  lerpSpeed: 0.12,          // How smoothly dot moves to new Y
  breathingAmount: 2,       // Subtle baseline oscillation

  // Heart rate config
  baseHeartRate: 60,        // Base BPM
  minHeartRate: 30,         // Minimum BPM (calm)
  maxHeartRate: 180,        // Maximum BPM (excited)
  heartRateLerp: 0.02,      // How smoothly heart rate changes
};

// ═══════════════════════════════════════════════════════════════════════════
// STATE
// ═══════════════════════════════════════════════════════════════════════════

let width = 0;
let height = 0;
let centerY = 0;

// Price data
let currentPrice = 0;
let previousPrice = 0;
let priceAtOpen = 0;
let rawPriceHistory = [];   // Raw prices for Y mapping
let priceMin = Infinity;
let priceMax = -Infinity;

// Smooth Y position for dot
let targetDotY = 0;
let currentDotY = 0;

// Trail of Y positions (the line that follows)
let trailY = [];

// Animation
let ripples = [];
let breathOffset = 0;
let startTime = Date.now();
let lastFrameTime = Date.now();

// Heart rate system
let currentHeartRate = CONFIG.baseHeartRate;  // Current BPM
let targetHeartRate = CONFIG.baseHeartRate;   // Target BPM
let heartPhase = 0;                            // Current phase in heart cycle

// Price momentum tracking
let priceHistory5s = [];                       // Prices over last 5 seconds
let priceMomentum = 0;                         // -1 to 1, negative = falling, positive = rising

// TPS tracking
let currentTPS = 0;
let previousTPS = 0;
let tpsHistory = [];                           // TPS over last few samples
let tpsMomentum = 0;                           // -1 to 1

// WebSocket
let ws = null;
let reconnectAttempts = 0;

// ═══════════════════════════════════════════════════════════════════════════
// CANVAS SETUP
// ═══════════════════════════════════════════════════════════════════════════

function resize() {
  const dpr = window.devicePixelRatio || 1;

  width = window.innerWidth;
  height = window.innerHeight;
  centerY = height * 0.45; // Line sits slightly above center

  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.style.width = width + 'px';
  canvas.style.height = height + 'px';

  ctx.scale(dpr, dpr);

  // Initialize dot position
  if (currentDotY === 0) {
    currentDotY = centerY;
    targetDotY = centerY;
  }
}

resize();
window.addEventListener('resize', resize);

// ═══════════════════════════════════════════════════════════════════════════
// WEBSOCKET - Binance real-time price stream
// ═══════════════════════════════════════════════════════════════════════════

function connectWebSocket() {
  ws = new WebSocket('wss://stream.binance.com:9443/ws/solusdt@trade');

  ws.onopen = () => {
    console.log('WebSocket connected');
    statusEl.textContent = 'live';
    statusEl.className = 'stat-value live';
    reconnectAttempts = 0;
  };

  ws.onmessage = (event) => {
    const data = JSON.parse(event.data);
    recordTrade(); // Track trade frequency for TPS estimation
    handlePriceUpdate(parseFloat(data.p));
  };

  ws.onerror = (error) => {
    console.error('WebSocket error:', error);
  };

  ws.onclose = () => {
    console.log('WebSocket closed, reconnecting...');
    statusEl.textContent = 'reconnecting';
    statusEl.className = 'stat-value';

    reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, reconnectAttempts), 30000);
    setTimeout(connectWebSocket, delay);
  };
}

function handlePriceUpdate(newPrice) {
  previousPrice = currentPrice;
  currentPrice = newPrice;

  // Set open price on first update
  if (priceAtOpen === 0) {
    priceAtOpen = currentPrice;
    fetch24hChange();
  }

  // Add to raw price history
  rawPriceHistory.push(currentPrice);
  if (rawPriceHistory.length > CONFIG.maxPoints) {
    rawPriceHistory.shift();
  }

  // Track price momentum (last 5 seconds)
  priceHistory5s.push({ price: newPrice, time: Date.now() });
  const cutoff = Date.now() - 5000;
  priceHistory5s = priceHistory5s.filter(p => p.time > cutoff);

  // Calculate price momentum
  if (priceHistory5s.length >= 2) {
    const oldPrice = priceHistory5s[0].price;
    const priceChange = (newPrice - oldPrice) / oldPrice;
    // Clamp to -1 to 1, with sensitivity scaling (0.1% change = full momentum)
    priceMomentum = Math.max(-1, Math.min(1, priceChange * 1000));
  }

  // Update heart rate based on new price data
  updateHeartRate();

  // Update price range with some padding
  updatePriceRange();

  // Update target Y for the dot
  targetDotY = priceToY(currentPrice);

  // Trigger ripple on significant change
  if (previousPrice > 0) {
    const changePercent = Math.abs((currentPrice - previousPrice) / previousPrice) * 100;
    if (changePercent > 0.01) {
      triggerRipple(changePercent);
    }
  }

  // Update UI
  updatePriceDisplay();
}

async function fetch24hChange() {
  try {
    const res = await fetch('https://api.binance.com/api/v3/ticker/24hr?symbol=SOLUSDT');
    const data = await res.json();
    priceAtOpen = parseFloat(data.openPrice);
  } catch (err) {
    console.error('Failed to fetch 24h data:', err);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// TPS TRACKING - Solana network transactions per second
// ═══════════════════════════════════════════════════════════════════════════

// Track trades per second to estimate network activity
let tradeTimestamps = [];

function recordTrade() {
  const now = Date.now();
  tradeTimestamps.push(now);
  // Keep only last 10 seconds
  tradeTimestamps = tradeTimestamps.filter(t => now - t < 10000);
}

function estimateTPSFromTrades() {
  // SOL/USDT is one of the most active pairs
  // Trade frequency correlates with overall network activity
  // Typical: 10-50 trades/sec on this pair when network is at 2000-4000 TPS
  const tradesPerSec = tradeTimestamps.length / 10;

  // Scale factor: roughly 80-100x from single pair trades to network TPS
  const estimatedTPS = Math.max(1000, tradesPerSec * 90 + 1500);

  return Math.min(5000, estimatedTPS); // Cap at reasonable max
}

async function fetchTPS() {
  // Estimate TPS based on trading activity we're observing
  const estimatedTPS = estimateTPSFromTrades();
  handleTPSUpdate(estimatedTPS);
}

function handleTPSUpdate(newTPS) {
  previousTPS = currentTPS;
  currentTPS = newTPS;

  // Add to history
  tpsHistory.push({ tps: newTPS, time: Date.now() });

  // Keep only last 30 seconds of data
  const cutoff = Date.now() - 30000;
  tpsHistory = tpsHistory.filter(t => t.time > cutoff);

  // Calculate TPS momentum
  if (tpsHistory.length >= 2) {
    const oldTPS = tpsHistory[0].tps;
    const tpsChange = (newTPS - oldTPS) / oldTPS;
    // Clamp to -1 to 1, with sensitivity scaling
    tpsMomentum = Math.max(-1, Math.min(1, tpsChange * 5));
  }

  updateHeartRate();
  updateTPSDisplay();
}

function updateTPSDisplay() {
  const tpsEl = document.getElementById('tps');
  if (tpsEl) {
    tpsEl.textContent = Math.round(currentTPS).toLocaleString();
  }

  const bpmEl = document.getElementById('bpm');
  if (bpmEl) {
    bpmEl.textContent = Math.round(currentHeartRate);
  }
}

// Start TPS polling (every 2 seconds)
setInterval(fetchTPS, 2000);
fetchTPS(); // Initial fetch

// ═══════════════════════════════════════════════════════════════════════════
// HEART RATE CALCULATION
// ═══════════════════════════════════════════════════════════════════════════

function updateHeartRate() {
  // Combine price and TPS momentum
  // Both contribute equally: price going up + TPS going up = max heart rate
  // Both going down = min heart rate

  const combinedMomentum = (priceMomentum + tpsMomentum) / 2;

  // Map combined momentum (-1 to 1) to heart rate range
  const range = CONFIG.maxHeartRate - CONFIG.minHeartRate;
  const center = (CONFIG.maxHeartRate + CONFIG.minHeartRate) / 2;

  targetHeartRate = center + (combinedMomentum * range / 2);

  // Clamp to bounds
  targetHeartRate = Math.max(CONFIG.minHeartRate, Math.min(CONFIG.maxHeartRate, targetHeartRate));
}

// ═══════════════════════════════════════════════════════════════════════════
// PRICE HELPERS
// ═══════════════════════════════════════════════════════════════════════════

function updatePriceRange() {
  if (rawPriceHistory.length < 2) return;

  const min = Math.min(...rawPriceHistory);
  const max = Math.max(...rawPriceHistory);
  const range = max - min;
  const padding = Math.max(range * 0.15, 0.5); // At least $0.50 padding

  priceMin = min - padding;
  priceMax = max + padding;
}

function priceToY(price) {
  if (priceMin === Infinity || priceMax === -Infinity || priceMax === priceMin) {
    return centerY;
  }

  const margin = height * 0.2; // Keep line in middle 60% of screen
  const range = priceMax - priceMin;
  const normalized = (price - priceMin) / range;

  // Inverted: higher price = lower Y (higher on screen)
  return height - margin - (normalized * (height - margin * 2));
}

// ═══════════════════════════════════════════════════════════════════════════
// UI UPDATES
// ═══════════════════════════════════════════════════════════════════════════

function updatePriceDisplay() {
  const priceStr = currentPrice.toFixed(2);
  updateSlotMachinePrice(priceStr);

  // Update 24h change
  if (priceAtOpen > 0) {
    const change24h = ((currentPrice - priceAtOpen) / priceAtOpen) * 100;
    const changeStr = (change24h >= 0 ? '+' : '') + change24h.toFixed(2) + '%';
    changeEl.textContent = changeStr;
    changeEl.className = 'change ' + (change24h >= 0 ? 'up' : 'down');
  }
}

function updateSlotMachinePrice(priceStr) {
  const container = document.getElementById('price-slot');
  if (!container) return;

  const fullStr = '$' + priceStr;
  const chars = fullStr.split('');

  // Initialize if empty
  if (container.children.length === 0) {
    initSlotMachine(container, chars.length);
  }

  const elements = container.querySelectorAll('.slot-digit, .slot-static');

  chars.forEach((char, i) => {
    const el = elements[i];
    if (!el) return;

    if (char === '$' || char === '.') {
      if (el.classList.contains('slot-static')) {
        el.textContent = char;
      }
    } else if (el.classList.contains('slot-digit')) {
      const currentDigit = el.dataset.digit;
      if (currentDigit !== char) {
        el.dataset.digit = char;
        const roll = el.querySelector('.slot-roll');
        if (roll) {
          const digitNum = parseInt(char, 10);
          roll.style.transform = `translateY(-${digitNum}em)`;
        }
      }
    }
  });
}

function initSlotMachine(container, length) {
  container.innerHTML = '';

  for (let i = 0; i < length; i++) {
    if (i === 0) {
      // Dollar sign
      const span = document.createElement('span');
      span.className = 'slot-static';
      span.textContent = '$';
      container.appendChild(span);
    } else if (i === length - 3) {
      // Decimal point
      const span = document.createElement('span');
      span.className = 'slot-static';
      span.textContent = '.';
      container.appendChild(span);
    } else {
      // Digit
      const digit = document.createElement('span');
      digit.className = 'slot-digit';
      digit.dataset.digit = '0';

      const roll = document.createElement('span');
      roll.className = 'slot-roll';

      for (let d = 0; d <= 9; d++) {
        const numSpan = document.createElement('span');
        numSpan.className = 'slot-num';
        numSpan.textContent = d;
        roll.appendChild(numSpan);
      }

      digit.appendChild(roll);
      container.appendChild(digit);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// RIPPLE EFFECTS
// ═══════════════════════════════════════════════════════════════════════════

function triggerRipple(magnitude) {
  const intensity = Math.min(1, magnitude * 8);

  ripples.push({
    radius: CONFIG.dotRadius,
    maxRadius: CONFIG.dotRadius + 50 * intensity,
    opacity: 0.7,
    created: Date.now()
  });

  // Keep max 5 ripples
  if (ripples.length > 5) {
    ripples.shift();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// RENDER
// ═══════════════════════════════════════════════════════════════════════════

function draw() {
  // Clear
  ctx.clearRect(0, 0, width, height);

  // Calculate delta time
  const now = Date.now();
  const deltaTime = (now - lastFrameTime) / 1000;
  lastFrameTime = now;

  // Smoothly interpolate heart rate
  currentHeartRate += (targetHeartRate - currentHeartRate) * CONFIG.heartRateLerp;

  // Convert BPM to radians per millisecond
  // At 60 BPM, one beat per second = 2π radians per second
  const beatsPerSecond = currentHeartRate / 60;
  const radiansPerSecond = beatsPerSecond * Math.PI * 2;

  // Update heart phase
  heartPhase += radiansPerSecond * deltaTime;

  // Create heartbeat-like oscillation (faster rise, slower fall)
  const heartWave = Math.sin(heartPhase);
  const heartbeat = heartWave > 0
    ? Math.pow(heartWave, 0.5)  // Sharper peak
    : heartWave * 0.5;          // Softer valley

  breathOffset = heartbeat * CONFIG.breathingAmount;

  // Smooth dot movement toward target
  currentDotY += (targetDotY - currentDotY) * CONFIG.lerpSpeed;

  // Add current Y to trail (with breathing)
  const dotY = currentDotY + breathOffset;
  trailY.push(dotY);

  // Trim trail to max length
  if (trailY.length > CONFIG.maxPoints) {
    trailY.shift();
  }

  // Need at least 2 points to draw
  if (trailY.length < 2) {
    requestAnimationFrame(draw);
    return;
  }

  // Determine color based on trend
  const isUp = rawPriceHistory.length > 1 ?
    rawPriceHistory[rawPriceHistory.length - 1] >= rawPriceHistory[0] : true;
  const lineColor = isUp ? CONFIG.lineColor : CONFIG.lineColorNegative;

  // Calculate X positions - line fills screen, dot at right edge
  const dotX = width - 40;
  const lineStartX = 40;
  const lineWidth = dotX - lineStartX;

  // Build points for the smooth curve
  const points = [];
  for (let i = 0; i < trailY.length; i++) {
    const progress = i / (trailY.length - 1);
    const x = lineStartX + progress * lineWidth;
    const y = trailY[i];
    points.push({ x, y });
  }

  // Draw gradient fill below line
  drawGradientFill(points, lineColor, dotX);

  // Draw smooth line
  drawSmoothLine(points, lineColor);

  // Draw dot at the end with ripples
  drawDot(dotX, dotY, lineColor);

  requestAnimationFrame(draw);
}

function drawGradientFill(points, color, rightEdge) {
  if (points.length < 2) return;

  const r = parseInt(color.slice(1, 3), 16);
  const g = parseInt(color.slice(3, 5), 16);
  const b = parseInt(color.slice(5, 7), 16);

  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.15)`);
  gradient.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, 0.05)`);
  gradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.moveTo(points[0].x, height);
  ctx.lineTo(points[0].x, points[0].y);

  // Draw smooth curve through points
  for (let i = 1; i < points.length - 1; i++) {
    const xc = (points[i].x + points[i + 1].x) / 2;
    const yc = (points[i].y + points[i + 1].y) / 2;
    ctx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
  }

  // Last point
  const lastPoint = points[points.length - 1];
  ctx.lineTo(lastPoint.x, lastPoint.y);
  ctx.lineTo(rightEdge, height);
  ctx.closePath();
  ctx.fill();
}

function drawSmoothLine(points, color) {
  if (points.length < 2) return;

  ctx.strokeStyle = color;
  ctx.lineWidth = CONFIG.lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Glow effect
  ctx.shadowColor = color;
  ctx.shadowBlur = 15;

  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);

  // Draw smooth bezier curve through points
  for (let i = 1; i < points.length - 1; i++) {
    const xc = (points[i].x + points[i + 1].x) / 2;
    const yc = (points[i].y + points[i + 1].y) / 2;
    ctx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
  }

  // Connect to last point
  const lastPoint = points[points.length - 1];
  ctx.lineTo(lastPoint.x, lastPoint.y);

  ctx.stroke();
  ctx.shadowBlur = 0;
}

function drawDot(x, y, color) {
  const r = parseInt(color.slice(1, 3), 16);
  const g = parseInt(color.slice(3, 5), 16);
  const b = parseInt(color.slice(5, 7), 16);

  // Heart rate affects glow intensity
  const heartRateNorm = (currentHeartRate - CONFIG.minHeartRate) / (CONFIG.maxHeartRate - CONFIG.minHeartRate);
  const heartWave = Math.sin(heartPhase);
  const pulseIntensity = heartWave > 0 ? Math.pow(heartWave, 0.5) : 0;

  // Dynamic glow based on heart rate
  const baseGlow = CONFIG.dotGlow;
  const maxExtraGlow = 40;
  const dynamicGlow = baseGlow + (pulseIntensity * maxExtraGlow * heartRateNorm);

  // Dynamic radius pulse
  const baseRadius = CONFIG.dotRadius;
  const radiusPulse = pulseIntensity * 4 * heartRateNorm;
  const currentRadius = baseRadius + radiusPulse;

  // Update and draw ripples
  const now = Date.now();
  ripples = ripples.filter(ripple => ripple.opacity > 0.01);

  for (const ripple of ripples) {
    const age = (now - ripple.created) / 1000;
    const progress = Math.min(1, age * 1.5);

    ripple.radius = CONFIG.dotRadius + (ripple.maxRadius - CONFIG.dotRadius) * easeOutCubic(progress);
    ripple.opacity = 0.7 * (1 - progress);

    ctx.beginPath();
    ctx.arc(x, y, ripple.radius, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${ripple.opacity})`;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Outer glow ring - pulses with heartbeat
  const outerRingSize = currentRadius + 8 + (pulseIntensity * 6 * heartRateNorm);
  const outerRingOpacity = 0.2 + (pulseIntensity * 0.2 * heartRateNorm);
  ctx.beginPath();
  ctx.arc(x, y, outerRingSize, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${outerRingOpacity})`;
  ctx.fill();

  // Main dot with dynamic glow
  ctx.beginPath();
  ctx.arc(x, y, currentRadius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = dynamicGlow;
  ctx.fill();
  ctx.shadowBlur = 0;

  // Inner highlight for depth
  ctx.beginPath();
  ctx.arc(x - 3, y - 3, currentRadius * 0.35, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
  ctx.fill();
}

// Easing function for smooth ripples
function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

// ═══════════════════════════════════════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════════════════════════════════════

// Connect to WebSocket
connectWebSocket();

// Start animation loop
requestAnimationFrame(draw);

// ═══════════════════════════════════════════════════════════════════════════
// SIMULATION MODE - Press 'S' to simulate pump to $300
// ═══════════════════════════════════════════════════════════════════════════

let simulating = false;
let simPrice = 0;
let simTarget = 300;

function startSimulation() {
  if (simulating) return;
  simulating = true;
  simPrice = currentPrice || 240;

  // Disconnect real feed
  if (ws) ws.close();

  console.log('🚀 SIMULATION MODE: Pumping to $300!');
  statusEl.textContent = 'SIMULATING';
  statusEl.className = 'stat-value';

  simulatePump();
}

function simulatePump() {
  if (!simulating) return;

  // Calculate how far we are to target
  const progress = (simPrice - 240) / (simTarget - 240);

  // Speed increases as we get closer - FOMO acceleration
  const baseSpeed = 0.05;
  const fomoMultiplier = 1 + progress * 4; // Gets faster near the top
  const volatility = (Math.random() - 0.3) * 0.8; // Mostly up, some dips

  // Price change with increasing momentum
  const change = (baseSpeed + volatility * 0.3) * fomoMultiplier;
  simPrice += change;

  // Add some realistic pullbacks
  if (Math.random() < 0.05) {
    simPrice -= Math.random() * 0.5; // Small dip
  }

  // Massive volume simulation - more trades as price rises
  const tradeFrequency = Math.floor(5 + progress * 20);
  for (let i = 0; i < tradeFrequency; i++) {
    recordTrade();
  }

  // Update price
  handlePriceUpdate(simPrice);

  // Continue until target
  if (simPrice < simTarget) {
    // Speed up updates as we pump harder
    const delay = Math.max(20, 100 - progress * 80);
    setTimeout(simulatePump, delay);
  } else {
    console.log('🎉 $300 REACHED!');
    // Keep it volatile at the top
    simulateVolatileTop();
  }
}

function simulateVolatileTop() {
  if (!simulating) return;

  // Wild swings around $300
  const swing = (Math.random() - 0.5) * 3;
  simPrice = Math.max(295, Math.min(305, simPrice + swing));

  // High volume
  for (let i = 0; i < 25; i++) {
    recordTrade();
  }

  handlePriceUpdate(simPrice);
  setTimeout(simulateVolatileTop, 50);
}

// Press 'S' to start simulation
document.addEventListener('keydown', (e) => {
  if (e.key === 's' || e.key === 'S') {
    startSimulation();
  }
  if (e.key === 'r' || e.key === 'R') {
    // Reset - reload page
    location.reload();
  }
});
