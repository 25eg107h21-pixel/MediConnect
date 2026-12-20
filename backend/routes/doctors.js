const express = require('express');
const { db, canDoctorAccessPatient } = require('../database');
const { requireAuth, requireRole } = require('../middleware/auth');
const { cleanString, parsePositiveInt, normalizeBooleanInt } = require('../services/validation');
const { buildFullUserResponse } = require('./auth');

const router = express.Router();

// GET /api/doctors — list available doctors for authenticated patients/doctors
router.get('/', requireAuth, (req, res) => {
  const doctors = db.prepare(
    `SELECT u.id, u.full_name, u.email,
            dp.specialization, dp.clinic_name, dp.experience_years,
            dp.bio, dp.consultation_hours, dp.is_accepting_patients
     FROM users u
     JOIN doctor_profiles dp ON dp.user_id = u.id
     WHERE u.role = 'doctor'
     ORDER BY dp.is_accepting_patients DESC, u.full_name ASC`
  ).all().map((doc) => ({
    ...doc,
    is_accepting_patients: Boolean(doc.is_accepting_patients),
  }));

  return res.json({ doctors });
});

// GET /api/doctors/profile
router.get('/profile', requireAuth, requireRole('doctor'), (req, res) => {
  return res.json({ user: buildFullUserResponse(req.user.id) });
});

// PUT /api/doctors/profile
router.put('/profile', requireAuth, requireRole('doctor'), (req, res) => {
  const fullName = cleanString(req.body.full_name, 120);
  const specialization = cleanString(req.body.specialization, 120);

  if (fullName && fullName.length < 2) {
    return res.status(400).json({ error: 'Full name must be at least 2 characters.' });
  }
  if (!specialization || specialization.length < 2) {
    return res.status(400).json({ error: 'Specialization is required.' });
  }

  if (fullName) {
    db.prepare("UPDATE users SET full_name = ?, updated_at = datetime('now') WHERE id = ?").run(
      fullName,
      req.user.id
    );
  }

  const expRaw = Number(req.body.experience_years);
  const experienceYears = Number.isFinite(expRaw) && expRaw >= 0 && expRaw <= 80 ? Math.floor(expRaw) : 0;

  db.prepare(
    `UPDATE doctor_profiles
     SET specialization = ?, license_number = ?, clinic_name = ?,
         experience_years = ?, bio = ?, consultation_hours = ?,
         is_accepting_patients = ?, updated_at = datetime('now')
     WHERE user_id = ?`
  ).run(
    specialization,
    cleanString(req.body.license_number, 60),
    cleanString(req.body.clinic_name, 140),
    experienceYears,
    cleanString(req.body.bio, 800),
    cleanString(req.body.consultation_hours, 120) || 'Mon-Fri, 09:00 - 17:00',
    normalizeBooleanInt(req.body.is_accepting_patients, 1),
    req.user.id
  );

  return res.json({
    message: 'Doctor profile updated.',
    user: buildFullUserResponse(req.user.id),
  });
});

// GET /api/doctors/patients — ONLY patients who have a care relationship with this doctor
router.get('/patients', requireAuth, requireRole('doctor'), (req, res) => {
  const patients = db.prepare(
    `SELECT DISTINCT u.id, u.full_name, u.email,
            pp.hearing_profile, pp.preferred_language,
            ap.communication_profile, ap.live_captions, ap.text_communication,
            ap.text_to_speech, ap.large_text, ap.high_contrast,
            ap.visual_instructions, ap.captions_font_size, ap.reduced_motion
     FROM users u
     LEFT JOIN patient_profiles pp ON pp.user_id = u.id
     LEFT JOIN accessibility_preferences ap ON ap.user_id = u.id
     WHERE u.role = 'patient'
       AND (
         u.id IN (SELECT patient_id FROM appointments WHERE doctor_id = ?)
         OR u.id IN (SELECT sender_id FROM messages WHERE receiver_id = ?)
         OR u.id IN (SELECT receiver_id FROM messages WHERE sender_id = ?)
         OR u.id IN (SELECT patient_id FROM medical_instructions WHERE doctor_id = ?)
       )
     ORDER BY u.full_name ASC`
  ).all(req.user.id, req.user.id, req.user.id, req.user.id).map((p) => ({
    id: p.id,
    full_name: p.full_name,
    email: p.email,
    hearing_profile: p.hearing_profile || 'Not specified',
    preferred_language: p.preferred_language || 'English',
    preferences: {
      communication_profile: p.communication_profile || 'live_captions',
      live_captions: Boolean(p.live_captions),
      text_communication: Boolean(p.text_communication),
      text_to_speech: Boolean(p.text_to_speech),
      large_text: Boolean(p.large_text),
      high_contrast: Boolean(p.high_contrast),
      visual_instructions: Boolean(p.visual_instructions),
      captions_font_size: p.captions_font_size || 'normal',
      reduced_motion: Boolean(p.reduced_motion),
    },
  }));

  return res.json({ patients });
});

// GET /api/doctors/patients/:patientId/preferences — authorized doctor lookup only
router.get('/patients/:patientId/preferences', requireAuth, requireRole('doctor'), (req, res) => {
  const patientId = parsePositiveInt(req.params.patientId);
  if (!patientId) {
    return res.status(400).json({ error: 'Invalid patient ID.' });
  }

  if (!canDoctorAccessPatient(req.user.id, patientId)) {
    return res.status(403).json({
      error: 'You are not authorized to view communication preferences for this patient.',
    });
  }

  const row = db.prepare(
    `SELECT u.id, u.full_name, pp.hearing_profile, pp.preferred_language,
            ap.communication_profile, ap.live_captions, ap.text_communication,
            ap.text_to_speech, ap.large_text, ap.high_contrast,
            ap.visual_instructions, ap.captions_font_size, ap.reduced_motion
     FROM users u
     LEFT JOIN patient_profiles pp ON pp.user_id = u.id
     LEFT JOIN accessibility_preferences ap ON ap.user_id = u.id
     WHERE u.id = ? AND u.role = 'patient'`
  ).get(patientId);

  if (!row) {
    return res.status(404).json({ error: 'Patient not found.' });
  }

  return res.json({
    patient: {
      id: row.id,
      full_name: row.full_name,
      hearing_profile: row.hearing_profile || 'Not specified',
      preferred_language: row.preferred_language || 'English',
      preferences: {
        communication_profile: row.communication_profile || 'live_captions',
        live_captions: Boolean(row.live_captions),
        text_communication: Boolean(row.text_communication),
        text_to_speech: Boolean(row.text_to_speech),
        large_text: Boolean(row.large_text),
        high_contrast: Boolean(row.high_contrast),
        visual_instructions: Boolean(row.visual_instructions),
        captions_font_size: row.captions_font_size || 'normal',
        reduced_motion: Boolean(row.reduced_motion),
      },
    },
  });
});

// GET /api/doctors/appointments — doctor's appointment list
router.get('/appointments', requireAuth, requireRole('doctor'), (req, res) => {
  const appointments = db.prepare(
    `SELECT a.*, u.full_name AS patient_name, u.email AS patient_email,
            pp.hearing_profile, ap.communication_profile, ap.live_captions,
            ap.text_to_speech, ap.high_contrast, ap.large_text, ap.visual_instructions
     FROM appointments a
     JOIN users u ON u.id = a.patient_id
     LEFT JOIN patient_profiles pp ON pp.user_id = a.patient_id
     LEFT JOIN accessibility_preferences ap ON ap.user_id = a.patient_id
     WHERE a.doctor_id = ?
     ORDER BY
       CASE WHEN a.status = 'pending' THEN 0 WHEN a.status = 'confirmed' THEN 1 ELSE 2 END,
       a.appointment_date ASC, a.appointment_time ASC`
  ).all(req.user.id);

  return res.json({ appointments });
});

module.exports = router;
