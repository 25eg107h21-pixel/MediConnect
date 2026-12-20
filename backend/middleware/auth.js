const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { db } = require('../database');

function getJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 16) {
    return process.env.JWT_SECRET;
  }
  // Ephemeral fallback for local dev only if .env is missing; warn clearly
  if (!global.__MEDICONNECT_EPHEMERAL_SECRET__) {
    global.__MEDICONNECT_EPHEMERAL_SECRET__ = crypto.randomBytes(48).toString('hex');
    console.warn('[MediConnect] Warning: JWT_SECRET not set in .env; using an ephemeral secret for this session. Copy .env.example to .env for persistent tokens.');
  }
  return global.__MEDICONNECT_EPHEMERAL_SECRET__;
}

function signToken(user) {
  const jti = crypto.randomUUID();
  const expiresIn = process.env.JWT_EXPIRES_IN || '24h';
  const token = jwt.sign(
    {
      sub: user.id,
      role: user.role,
      email: user.email,
      name: user.full_name,
      jti,
    },
    getJwtSecret(),
    { expiresIn }
  );
  return { token, jti };
}

function verifyTokenString(token) {
  if (!token) return null;
  const payload = jwt.verify(token, getJwtSecret());
  if (payload.jti) {
    const revoked = db.prepare('SELECT jti FROM revoked_tokens WHERE jti = ?').get(payload.jti);
    if (revoked) {
      const err = new Error('Token has been revoked');
      err.name = 'TokenRevokedError';
      throw err;
    }
  }
  const user = db.prepare(
    'SELECT id, role, full_name, email, created_at FROM users WHERE id = ?'
  ).get(payload.sub);
  if (!user) {
    const err = new Error('User not found');
    err.name = 'UnauthorizedError';
    throw err;
  }
  return { user, payload };
}

function extractToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  // Support simple cookie fallback
  const cookieHeader = req.headers.cookie || '';
  const match = cookieHeader.match(/(?:^|;\s*)mc_token=([^;]+)/);
  if (match) {
    return decodeURIComponent(match[1]);
  }
  return null;
}

function requireAuth(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required. Please log in.' });
    }
    const result = verifyTokenString(token);
    req.user = result.user;
    req.tokenPayload = result.payload;
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired session. Please log in again.' });
  }
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Access denied. This endpoint is restricted to: ${allowedRoles.join(', ')}.`,
      });
    }
    return next();
  };
}

function revokeToken(payload) {
  if (!payload || !payload.jti) return;
  const expiresAt = payload.exp || Math.floor(Date.now() / 1000) + 86400;
  db.prepare(
    'INSERT OR IGNORE INTO revoked_tokens (jti, expires_at) VALUES (?, ?)'
  ).run(payload.jti, expiresAt);
}

module.exports = {
  getJwtSecret,
  signToken,
  verifyTokenString,
  extractToken,
  requireAuth,
  requireRole,
  revokeToken,
};
