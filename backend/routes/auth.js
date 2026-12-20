const express = require('express');
const bcrypt = require('bcryptjs');
const { db, transaction } = require('../database');
const { signToken, requireAuth, revokeToken } = require('../middleware/auth');
const { cleanString, isValidEmail, isValidPassword } = require('../services/validation');

const router = express.Router();

const COMMUNICATION_PROFILES = new Set([
  'live_captions',
  'text_only',
  'tts_assisted',
  'visual_first',
  'tactile_high_contrast',
]);

function buildFullUserResponse(userId) {
  const user = db.prepare(
    'SELECT id, role, full_name, email, created_at, updated_at FROM users WHERE id = ?'
  ).get(userId);
  if (!user) return null;

  const preferences = db.prepare(
    `SELECT communication_profile, live_captions, text_communication, text_to_speech,
            large_text, high_contrast, visual_instructions, speech_rate,
            preferred_voice, captions_font_size, reduced_motion, updated_at
     FROM accessibility_preferences WHERE user_id = ?`
  ).get(userId);

  let profile = null;
  if (user.role === 'patient') {
    profile = db.prepare(
      `SELECT date_of_birth, phone, emergency_contact, hearing_profile,
              preferred_language, notes, updated_at
       FROM patient_profiles WHERE user_id = ?`
    ).get(userId);
  } else {
    profile = db.prepare(
      `SELECT specialization, license_number, clinic_name, experience_years,
              bio, consultation_hours, is_accepting_patients, updated_at
       FROM doctor_profiles WHERE user_id = ?`
    ).get(userId);
  }

  return {
    ...user,
    profile: profile || {},
    preferences: preferences
      ? {
          ...preferences,
          live_captions: Boolean(preferences.live_captions),
          text_communication: Boolean(preferences.text_communication),
          text_to_speech: Boolean(preferences.text_to_speech),
          large_text: Boolean(preferences.large_text),
          high_contrast: Boolean(preferences.high_contrast),
          visual_instructions: Boolean(preferences.visual_instructions),
          reduced_motion: Boolean(preferences.reduced_motion),
        }
      : null,
  };
}

// POST /api/auth/register
router.post('/register', async (req, res, next) => {
  try {
    const role = cleanString(req.body.role, 20).toLowerCase();
    const fullName = cleanString(req.body.full_name || req.body.fullName, 120);
    const email = cleanString(req.body.email, 254).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    if (!['patient', 'doctor'].includes(role)) {
      return res.status(400).json({ error: 'Role must be either "patient" or "doctor".' });
    }
    if (fullName.length < 2) {
      return res.status(400).json({ error: 'Please provide your full name (at least 2 characters).' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Please provide a valid email address.' });
    }
    if (!isValidPassword(password)) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const specialization = cleanString(req.body.specialization, 120);
    if (role === 'doctor' && specialization.length < 2) {
      return res.status(400).json({ error: 'Doctors must specify their medical specialization.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const newUserId = transaction(() => {
      const insertUser = db.prepare(
        'INSERT INTO users (role, full_name, email, password_hash) VALUES (?, ?, ?, ?)'
      ).run(role, fullName, email, passwordHash);

      const userId = Number(insertUser.lastInsertRowid);

      const requestedCommProfile =
        req.body.communication_profile || req.body.primaryPreference || req.body.primary_preference;
      const commProfile = COMMUNICATION_PROFILES.has(requestedCommProfile)
        ? requestedCommProfile
        : 'live_captions';

      db.prepare(
        'INSERT INTO accessibility_preferences (user_id, communication_profile) VALUES (?, ?)'
      ).run(userId, commProfile);

      if (role === 'patient') {
        db.prepare(
          `INSERT INTO patient_profiles
           (user_id, date_of_birth, phone, emergency_contact, hearing_profile, preferred_language, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          userId,
          cleanString(req.body.date_of_birth || req.body.dateOfBirth, 20),
          cleanString(req.body.phone, 40),
          cleanString(req.body.emergency_contact || req.body.emergencyContact, 120),
          cleanString(req.body.hearing_profile || req.body.communicationIdentity, 60) || 'Deaf',
          cleanString(req.body.preferred_language || req.body.preferredLanguage, 60) || 'English',
          cleanString(req.body.notes, 500)
        );
      } else {
        const expYearsRaw = Number(req.body.experience_years ?? req.body.experienceYears);
        const experienceYears = Number.isFinite(expYearsRaw) && expYearsRaw >= 0 && expYearsRaw <= 80
          ? Math.floor(expYearsRaw)
          : 0;
        db.prepare(
          `INSERT INTO doctor_profiles
           (user_id, specialization, license_number, clinic_name, experience_years, bio, consultation_hours)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          userId,
          specialization,
          cleanString(req.body.license_number || req.body.licenseNumber, 60),
          cleanString(req.body.clinic_name || req.body.clinicName, 140),
          experienceYears,
          cleanString(req.body.bio, 800),
          cleanString(req.body.consultation_hours || req.body.consultationHours, 120) || 'Mon-Fri, 09:00 - 17:00'
        );
      }

      return userId;
    });

    const userRecord = db.prepare('SELECT id, role, full_name, email FROM users WHERE id = ?').get(newUserId);
    const { token } = signToken(userRecord);

    res.cookie('mc_token', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 24 * 60 * 60 * 1000,
    });

    return res.status(201).json({
      message: 'Account created successfully.',
      token,
      user: buildFullUserResponse(newUserId),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/login
router.post('/login', async (req, res, next) => {
  try {
    const email = cleanString(req.body.email, 254).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    if (!isValidEmail(email) || !password) {
      return res.status(400).json({ error: 'Please enter a valid email and password.' });
    }

    const user = db.prepare(
      'SELECT id, role, full_name, email, password_hash FROM users WHERE email = ?'
    ).get(email);

    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const matches = await bcrypt.compare(password, user.password_hash);
    if (!matches) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const { token } = signToken(user);

    res.cookie('mc_token', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 24 * 60 * 60 * 1000,
    });

    return res.json({
      message: 'Login successful.',
      token,
      user: buildFullUserResponse(user.id),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/logout
router.post('/logout', requireAuth, (req, res) => {
  revokeToken(req.tokenPayload);
  res.clearCookie('mc_token');
  return res.json({ message: 'Logged out successfully.' });
});

// GET /api/auth/me
router.get('/me', requireAuth, (req, res) => {
  const full = buildFullUserResponse(req.user.id);
  return res.json({ user: full });
});

module.exports = router;
module.exports.buildFullUserResponse = buildFullUserResponse;
