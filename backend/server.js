require('dotenv').config();
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { Server } = require('socket.io');

const { initDatabase, canDoctorAccessPatient, db } = require('./database');
const { seedDemoData } = require('./seed');
const { verifyTokenString } = require('./middleware/auth');

const authRoutes = require('./routes/auth');
const patientRoutes = require('./routes/patients');
const doctorRoutes = require('./routes/doctors');
const appointmentRoutes = require('./routes/appointments');
const messageRoutes = require('./routes/messages');
const instructionRoutes = require('./routes/instructions');

initDatabase();
if (process.env.SEED_DEMO_DATA !== 'false') {
  seedDemoData();
}

const app = express();
const server = http.createServer(app);

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT) || 3000;

function getLocalIpv4Addresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        addresses.push({ name, address: iface.address });
      }
    }
  }
  return addresses;
}

const configuredOrigins = new Set(
  (process.env.CORS_ORIGIN || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
);

function isPrivateLanOrigin(origin) {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '[::1]' ||
      hostname.endsWith('.local')
    ) {
      return true;
    }
    // Allow private RFC1918, link-local (169.254.x.x), and CGNAT/Tailscale (100.64-127.x.x) IPv4 addresses
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
    if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
    const match172 = hostname.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
    if (match172) {
      const second = Number(match172[1]);
      if (second >= 16 && second <= 31) return true;
    }
    const match100 = hostname.match(/^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
    if (match100) {
      const second = Number(match100[1]);
      if (second >= 64 && second <= 127) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function corsOriginHandler(origin, callback) {
  // Allow same-origin / server-to-server / curl requests with no Origin header
  if (!origin) return callback(null, true);
  if (
    configuredOrigins.has('*') ||
    configuredOrigins.has(origin) ||
    process.env.NODE_ENV !== 'production' ||
    isPrivateLanOrigin(origin)
  ) {
    return callback(null, true);
  }
  return callback(null, false);
}

const io = new Server(server, {
  cors: {
    origin: corsOriginHandler,
    credentials: true,
  },
});

app.set('io', io);

// Security headers while keeping preserved landing page inline CSS/JS working cleanly
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

app.use(
  cors({
    origin: corsOriginHandler,
    credentials: true,
  })
);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'MediConnect API',
    timestamp: new Date().toISOString(),
    disclaimer: 'Hackathon prototype using fictional demo data. Not for emergency care or clinical diagnosis.',
  });
});

// REST API Routes
app.use('/api/auth', authRoutes);
app.use('/api/patients', patientRoutes);
app.use('/api/doctors', doctorRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/instructions', instructionRoutes);

// 404 for unknown API routes
app.use('/api', (req, res) => {
  res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
});

// Serve frontend static assets
const frontendDir = path.join(__dirname, '..', 'frontend');
app.use(express.static(frontendDir));

// Explicit page routes
app.get('/', (req, res) => {
  res.sendFile(path.join(frontendDir, 'index.html'));
});
app.get('/auth', (req, res) => {
  res.sendFile(path.join(frontendDir, 'auth.html'));
});
app.get('/patient-dashboard', (req, res) => {
  res.sendFile(path.join(frontendDir, 'patient-dashboard.html'));
});
app.get('/doctor-dashboard', (req, res) => {
  res.sendFile(path.join(frontendDir, 'doctor-dashboard.html'));
});

// Socket.IO authenticated real-time messaging & live caption relay
io.use((socket, next) => {
  try {
    const token =
      socket.handshake.auth?.token ||
      (socket.handshake.headers?.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) {
      return next(new Error('Authentication required'));
    }
    const verified = verifyTokenString(token);
    socket.user = verified.user;
    return next();
  } catch {
    return next(new Error('Invalid or expired authentication token'));
  }
});

io.on('connection', (socket) => {
  const userRoom = `user:${socket.user.id}`;
  socket.join(userRoom);

  function canMessageTarget(targetId) {
    if (!Number.isInteger(targetId) || targetId <= 0) return false;
    const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(targetId);
    if (!target || target.role === socket.user.role) return false;
    if (socket.user.role === 'doctor') {
      return canDoctorAccessPatient(socket.user.id, targetId);
    }
    return true;
  }

  socket.on('typing', ({ receiverId, isTyping }) => {
    const targetId = Number(receiverId);
    if (!canMessageTarget(targetId)) return;
    io.to(`user:${targetId}`).emit('typing:status', {
      senderId: socket.user.id,
      senderName: socket.user.full_name,
      isTyping: Boolean(isTyping),
    });
  });

  // Optional live caption snippet sharing during an active session
  socket.on('caption:live', ({ receiverId, text, isFinal }) => {
    const targetId = Number(receiverId);
    if (!canMessageTarget(targetId)) return;
    if (typeof text !== 'string') return;
    const clipped = text.trim().slice(0, 500);
    if (!clipped) return;
    io.to(`user:${targetId}`).emit('caption:incoming', {
      senderId: socket.user.id,
      senderName: socket.user.full_name,
      text: clipped,
      isFinal: Boolean(isFinal),
      timestamp: new Date().toISOString(),
    });
  });
});

// Centralized safe error handler
app.use((err, req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }
  console.error('[MediConnect Error]', err?.message || err);
  return res.status(500).json({
    error: 'An unexpected server error occurred. Please try again.',
  });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`[MediConnect] Server listening on ${HOST}:${PORT}`);
    console.log(`[MediConnect] Local access:     http://localhost:${PORT}/`);
    const lanAddresses = getLocalIpv4Addresses();
    if (lanAddresses.length > 0) {
      console.log('[MediConnect] Same Wi-Fi / LAN access:');
      for (const { name, address } of lanAddresses) {
        console.log(`  - ${name}: http://${address}:${PORT}/`);
      }
    }
    console.log(`[MediConnect] Auth portal:      http://localhost:${PORT}/auth.html`);
    console.log(`[MediConnect] Patient portal:   http://localhost:${PORT}/patient-dashboard.html`);
    console.log(`[MediConnect] Doctor portal:    http://localhost:${PORT}/doctor-dashboard.html`);
  });
}

module.exports = { app, server, io };
