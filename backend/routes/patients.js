const express = require('express');
const { db } = require('../database');
const { requireAuth, requireRole } = require('../middleware/auth');
const { cleanString, isValidDate, normalizeBooleanInt } = require('../services/validation');
const { buildFullUserResponse } = require('./auth');

const router = express.Router();

const ALLOWED_COMM_PROFILES = new Set([
  'live_captions',
  'text_only',
  'tts_assisted',
  'visual_first',
  'tactile_high_contrast',
]);

const ALLOWED_CAPTION_SIZES = new Set(['normal', 'large', 'xlarge']);

// GET /api/patients/profile
router.get('/profile', requireAuth, requireRole('patient'), (req, res) => {
  return res.json({ user: buildFullUserResponse(req.user.id) });
});

// PUT /api/patients/profile
router.put('/profile', requireAuth, requireRole('patient'), (req, res) => {
  const fullName = cleanString(req.body.full_name, 120);
  if (fullName && fullName.length < 2) {
    return res.status(400).json({ error: 'Full name must be at least 2 characters.' });
  }

  const dob = cleanString(req.body.date_of_birth, 20);
  if (dob && !isValidDate(dob)) {
    return res.status(400).json({ error: 'Date of birth must use YYYY-MM-DD format.' });
  }

  if (fullName) {
    db.prepare("UPDATE users SET full_name = ?, updated_at = datetime('now') WHERE id = ?").run(
      fullName,
      req.user.id
    );
  }

  db.prepare(
    `UPDATE patient_profiles
     SET date_of_birth = ?, phone = ?, emergency_contact = ?,
         hearing_profile = ?, preferred_language = ?, notes = ?,
         updated_at = datetime('now')
     WHERE user_id = ?`
  ).run(
    dob,
    cleanString(req.body.phone, 40),
    cleanString(req.body.emergency_contact, 120),
    cleanString(req.body.hearing_profile, 60) || 'Deaf',
    cleanString(req.body.preferred_language, 60) || 'English',
    cleanString(req.body.notes, 500),
    req.user.id
  );

  return res.json({
    message: 'Patient profile updated.',
    user: buildFullUserResponse(req.user.id),
  });
});

// GET /api/patients/preferences (also usable by any authenticated user for their own preferences)
router.get('/preferences', requireAuth, (req, res) => {
  const prefs = db.prepare(
    `SELECT communication_profile, live_captions, text_communication, text_to_speech,
            large_text, high_contrast, visual_instructions, speech_rate,
            preferred_voice, captions_font_size, reduced_motion, updated_at
     FROM accessibility_preferences WHERE user_id = ?`
  ).get(req.user.id);

  if (!prefs) {
    return res.status(404).json({ error: 'Accessibility preferences not found.' });
  }

  return res.json({
    preferences: {
      ...prefs,
      live_captions: Boolean(prefs.live_captions),
      text_communication: Boolean(prefs.text_communication),
      text_to_speech: Boolean(prefs.text_to_speech),
      large_text: Boolean(prefs.large_text),
      high_contrast: Boolean(prefs.high_contrast),
      visual_instructions: Boolean(prefs.visual_instructions),
      reduced_motion: Boolean(prefs.reduced_motion),
    },
  });
});

// PUT /api/patients/preferences
router.put('/preferences', requireAuth, (req, res) => {
  const existing = db.prepare(
    'SELECT * FROM accessibility_preferences WHERE user_id = ?'
  ).get(req.user.id);

  if (!existing) {
    return res.status(404).json({ error: 'Accessibility preferences not found.' });
  }

  const communicationProfile = ALLOWED_COMM_PROFILES.has(req.body.communication_profile)
    ? req.body.communication_profile
    : existing.communication_profile;

  const captionsFontSize = ALLOWED_CAPTION_SIZES.has(req.body.captions_font_size)
    ? req.body.captions_font_size
    : existing.captions_font_size;

  const rateInput = Number(req.body.speech_rate);
  const speechRate = Number.isFinite(rateInput)
    ? Math.min(2.0, Math.max(0.5, Math.round(rateInput * 10) / 10))
    : existing.speech_rate;

  const preferredVoice = req.body.preferred_voice !== undefined
    ? cleanString(req.body.preferred_voice, 150)
    : existing.preferred_voice;

  db.prepare(
    `UPDATE accessibility_preferences
     SET communication_profile = ?,
         live_captions = ?,
         text_communication = ?,
         text_to_speech = ?,
         large_text = ?,
         high_contrast = ?,
         visual_instructions = ?,
         speech_rate = ?,
         preferred_voice = ?,
         captions_font_size = ?,
         reduced_motion = ?,
         updated_at = datetime('now')
     WHERE user_id = ?`
  ).run(
    communicationProfile,
    normalizeBooleanInt(req.body.live_captions, existing.live_captions),
    normalizeBooleanInt(req.body.text_communication, existing.text_communication),
    normalizeBooleanInt(req.body.text_to_speech, existing.text_to_speech),
    normalizeBooleanInt(req.body.large_text, existing.large_text),
    normalizeBooleanInt(req.body.high_contrast, existing.high_contrast),
    normalizeBooleanInt(req.body.visual_instructions, existing.visual_instructions),
    speechRate,
    preferredVoice,
    captionsFontSize,
    normalizeBooleanInt(req.body.reduced_motion, existing.reduced_motion),
    req.user.id
  );

  const updated = db.prepare(
    `SELECT communication_profile, live_captions, text_communication, text_to_speech,
            large_text, high_contrast, visual_instructions, speech_rate,
            preferred_voice, captions_font_size, reduced_motion, updated_at
     FROM accessibility_preferences WHERE user_id = ?`
  ).get(req.user.id);

  return res.json({
    message: 'Accessibility preferences saved.',
    preferences: {
      ...updated,
      live_captions: Boolean(updated.live_captions),
      text_communication: Boolean(updated.text_communication),
      text_to_speech: Boolean(updated.text_to_speech),
      large_text: Boolean(updated.large_text),
      high_contrast: Boolean(updated.high_contrast),
      visual_instructions: Boolean(updated.visual_instructions),
      reduced_motion: Boolean(updated.reduced_motion),
    },
  });
});

// GET /api/patients/appointments — convenience endpoint
router.get('/appointments', requireAuth, requireRole('patient'), (req, res) => {
  const appointments = db.prepare(
    `SELECT a.*, u.full_name AS doctor_name, u.email AS doctor_email,
            dp.specialization, dp.clinic_name
     FROM appointments a
     JOIN users u ON u.id = a.doctor_id
     LEFT JOIN doctor_profiles dp ON dp.user_id = a.doctor_id
     WHERE a.patient_id = ?
     ORDER BY a.appointment_date DESC, a.appointment_time DESC`
  ).all(req.user.id);

  return res.json({ appointments });
});

// GET /api/patients/instructions — convenience endpoint
router.get('/instructions', requireAuth, requireRole('patient'), (req, res) => {
  const rows = db.prepare(
    `SELECT mi.*, u.full_name AS doctor_name, dp.specialization
     FROM medical_instructions mi
     JOIN users u ON u.id = mi.doctor_id
     LEFT JOIN doctor_profiles dp ON dp.user_id = mi.doctor_id
     WHERE mi.patient_id = ?
     ORDER BY mi.created_at DESC`
  ).all(req.user.id);

  const instructions = rows.map((row) => ({
    ...row,
    is_sample: Boolean(row.is_sample),
    steps: JSON.parse(row.steps_json || '[]'),
  }));

  return res.json({ instructions });
});

module.exports = router;
