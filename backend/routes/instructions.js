const express = require('express');
const { db, canDoctorAccessPatient } = require('../database');
const { requireAuth, requireRole } = require('../middleware/auth');
const {
  cleanString,
  parsePositiveInt,
  validateSteps,
  isValidDate,
  safeJsonParse,
} = require('../services/validation');

const router = express.Router();

const ALLOWED_CATEGORIES = new Set([
  'medication',
  'procedure',
  'followup',
  'post_consultation',
  'general',
]);

function formatInstruction(row) {
  return {
    id: row.id,
    doctor_id: row.doctor_id,
    patient_id: row.patient_id,
    appointment_id: row.appointment_id,
    doctor_name: row.doctor_name,
    patient_name: row.patient_name,
    specialization: row.specialization || '',
    title: row.title,
    category: row.category,
    summary: row.summary,
    steps: safeJsonParse(row.steps_json, []),
    warnings: row.warnings || '',
    follow_up_date: row.follow_up_date || '',
    is_sample: Boolean(row.is_sample),
    acknowledged_at: row.acknowledged_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// GET /api/instructions — scoped to current user (patient sees received; doctor sees created)
router.get('/', requireAuth, (req, res) => {
  let rows;
  if (req.user.role === 'patient') {
    rows = db.prepare(
      `SELECT mi.*, d.full_name AS doctor_name, p.full_name AS patient_name,
              dp.specialization
       FROM medical_instructions mi
       JOIN users d ON d.id = mi.doctor_id
       JOIN users p ON p.id = mi.patient_id
       LEFT JOIN doctor_profiles dp ON dp.user_id = mi.doctor_id
       WHERE mi.patient_id = ?
       ORDER BY mi.created_at DESC, mi.id DESC`
    ).all(req.user.id);
  } else {
    const patientFilter = req.query.patient_id ? parsePositiveInt(req.query.patient_id) : null;
    if (patientFilter) {
      rows = db.prepare(
        `SELECT mi.*, d.full_name AS doctor_name, p.full_name AS patient_name,
                dp.specialization
         FROM medical_instructions mi
         JOIN users d ON d.id = mi.doctor_id
         JOIN users p ON p.id = mi.patient_id
         LEFT JOIN doctor_profiles dp ON dp.user_id = mi.doctor_id
         WHERE mi.doctor_id = ? AND mi.patient_id = ?
         ORDER BY mi.created_at DESC, mi.id DESC`
      ).all(req.user.id, patientFilter);
    } else {
      rows = db.prepare(
        `SELECT mi.*, d.full_name AS doctor_name, p.full_name AS patient_name,
                dp.specialization
         FROM medical_instructions mi
         JOIN users d ON d.id = mi.doctor_id
         JOIN users p ON p.id = mi.patient_id
         LEFT JOIN doctor_profiles dp ON dp.user_id = mi.doctor_id
         WHERE mi.doctor_id = ?
         ORDER BY mi.created_at DESC, mi.id DESC`
      ).all(req.user.id);
    }
  }

  return res.json({ instructions: rows.map(formatInstruction) });
});

// GET /api/instructions/:id
router.get('/:id', requireAuth, (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid instruction ID.' });

  const row = db.prepare(
    `SELECT mi.*, d.full_name AS doctor_name, p.full_name AS patient_name,
            dp.specialization
     FROM medical_instructions mi
     JOIN users d ON d.id = mi.doctor_id
     JOIN users p ON p.id = mi.patient_id
     LEFT JOIN doctor_profiles dp ON dp.user_id = mi.doctor_id
     WHERE mi.id = ?`
  ).get(id);

  if (!row) return res.status(404).json({ error: 'Instruction not found.' });
  if (row.patient_id !== req.user.id && row.doctor_id !== req.user.id) {
    return res.status(403).json({ error: 'You are not authorized to view this instruction.' });
  }

  return res.json({ instruction: formatInstruction(row) });
});

// POST /api/instructions — doctor creates and shares a visual instruction with a patient
router.post('/', requireAuth, requireRole('doctor'), (req, res) => {
  const patientId = parsePositiveInt(req.body.patient_id);
  const title = cleanString(req.body.title, 150);
  const category = cleanString(req.body.category, 40).toLowerCase();
  const summary = cleanString(req.body.summary, 600);
  const warnings = cleanString(req.body.warnings, 400);
  const followUpDate = cleanString(req.body.follow_up_date, 20);
  const appointmentId = req.body.appointment_id ? parsePositiveInt(req.body.appointment_id) : null;

  if (!patientId) {
    return res.status(400).json({ error: 'Please select a patient.' });
  }
  const patient = db.prepare("SELECT id, full_name FROM users WHERE id = ? AND role = 'patient'").get(patientId);
  if (!patient) {
    return res.status(404).json({ error: 'Patient not found.' });
  }
  if (!canDoctorAccessPatient(req.user.id, patientId)) {
    return res.status(403).json({
      error: 'You can only share instructions with patients connected to your practice.',
    });
  }
  if (title.length < 3) {
    return res.status(400).json({ error: 'Instruction title must be at least 3 characters.' });
  }
  if (!ALLOWED_CATEGORIES.has(category)) {
    return res.status(400).json({ error: 'Please select a valid instruction category.' });
  }
  if (summary.length < 5) {
    return res.status(400).json({ error: 'Please provide a brief plain-language summary.' });
  }
  if (followUpDate && !isValidDate(followUpDate)) {
    return res.status(400).json({ error: 'Follow-up date must use YYYY-MM-DD format.' });
  }

  const stepCheck = validateSteps(req.body.steps);
  if (stepCheck.error) {
    return res.status(400).json({ error: stepCheck.error });
  }

  const result = db.prepare(
    `INSERT INTO medical_instructions
     (doctor_id, patient_id, appointment_id, title, category, summary, steps_json, warnings, follow_up_date, is_sample)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
  ).run(
    req.user.id,
    patientId,
    appointmentId,
    title,
    category,
    summary,
    JSON.stringify(stepCheck.steps),
    warnings,
    followUpDate
  );

  const created = db.prepare(
    `SELECT mi.*, d.full_name AS doctor_name, p.full_name AS patient_name,
            dp.specialization
     FROM medical_instructions mi
     JOIN users d ON d.id = mi.doctor_id
     JOIN users p ON p.id = mi.patient_id
     LEFT JOIN doctor_profiles dp ON dp.user_id = mi.doctor_id
     WHERE mi.id = ?`
  ).get(Number(result.lastInsertRowid));

  const formatted = formatInstruction(created);

  const io = req.app.get('io');
  if (io) {
    io.to(`user:${patientId}`).emit('instruction:shared', formatted);
  }

  return res.status(201).json({
    message: 'Visual medical instruction shared with patient.',
    instruction: formatted,
  });
});

// PUT /api/instructions/:id — doctor edits their own shared instruction
router.put('/:id', requireAuth, requireRole('doctor'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid instruction ID.' });

  const existing = db.prepare('SELECT * FROM medical_instructions WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Instruction not found.' });
  if (existing.doctor_id !== req.user.id) {
    return res.status(403).json({ error: 'You are not authorized to edit this instruction.' });
  }

  const title = cleanString(req.body.title, 150) || existing.title;
  const category = ALLOWED_CATEGORIES.has(cleanString(req.body.category, 40).toLowerCase())
    ? cleanString(req.body.category, 40).toLowerCase()
    : existing.category;
  const summary = cleanString(req.body.summary, 600) || existing.summary;
  const warnings = req.body.warnings !== undefined ? cleanString(req.body.warnings, 400) : existing.warnings;
  const followUpDate = req.body.follow_up_date !== undefined
    ? cleanString(req.body.follow_up_date, 20)
    : existing.follow_up_date;

  if (followUpDate && !isValidDate(followUpDate)) {
    return res.status(400).json({ error: 'Follow-up date must use YYYY-MM-DD format.' });
  }

  let stepsJson = existing.steps_json;
  if (req.body.steps !== undefined) {
    const stepCheck = validateSteps(req.body.steps);
    if (stepCheck.error) {
      return res.status(400).json({ error: stepCheck.error });
    }
    stepsJson = JSON.stringify(stepCheck.steps);
  }

  db.prepare(
    `UPDATE medical_instructions
     SET title = ?, category = ?, summary = ?, steps_json = ?,
         warnings = ?, follow_up_date = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(title, category, summary, stepsJson, warnings, followUpDate, id);

  const updated = db.prepare(
    `SELECT mi.*, d.full_name AS doctor_name, p.full_name AS patient_name,
            dp.specialization
     FROM medical_instructions mi
     JOIN users d ON d.id = mi.doctor_id
     JOIN users p ON p.id = mi.patient_id
     LEFT JOIN doctor_profiles dp ON dp.user_id = mi.doctor_id
     WHERE mi.id = ?`
  ).get(id);

  const formatted = formatInstruction(updated);

  const io = req.app.get('io');
  if (io) {
    io.to(`user:${existing.patient_id}`).emit('instruction:updated', formatted);
  }

  return res.json({
    message: 'Instruction updated.',
    instruction: formatted,
  });
});

// POST /api/instructions/:id/acknowledge — patient confirms they reviewed the instruction
router.post('/:id/acknowledge', requireAuth, requireRole('patient'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid instruction ID.' });

  const existing = db.prepare('SELECT * FROM medical_instructions WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Instruction not found.' });
  if (existing.patient_id !== req.user.id) {
    return res.status(403).json({ error: 'You are not authorized to acknowledge this instruction.' });
  }

  db.prepare(
    "UPDATE medical_instructions SET acknowledged_at = datetime('now'), updated_at = datetime('now') WHERE id = ?"
  ).run(id);

  const updated = db.prepare(
    `SELECT mi.*, d.full_name AS doctor_name, p.full_name AS patient_name,
            dp.specialization
     FROM medical_instructions mi
     JOIN users d ON d.id = mi.doctor_id
     JOIN users p ON p.id = mi.patient_id
     LEFT JOIN doctor_profiles dp ON dp.user_id = mi.doctor_id
     WHERE mi.id = ?`
  ).get(id);

  return res.json({
    message: 'Marked as reviewed.',
    instruction: formatInstruction(updated),
  });
});

module.exports = router;
