const express = require('express');
const { db } = require('../database');
const { requireAuth, requireRole } = require('../middleware/auth');
const {
  cleanString,
  isValidDate,
  isValidTime,
  isFutureOrTodayDateTime,
  parsePositiveInt,
} = require('../services/validation');

const router = express.Router();

const ALLOWED_COMM_MODES = new Set([
  'Live Captions + Text',
  'Text-Only Messaging',
  'Text-to-Speech Assisted',
  'Visual Instructions First',
  'High-Contrast / Tactile-Friendly',
]);

// GET /api/appointments — list appointments scoped strictly to the logged-in user
router.get('/', requireAuth, (req, res) => {
  const statusFilter = cleanString(req.query.status, 20).toLowerCase();
  const validStatuses = new Set(['pending', 'confirmed', 'rejected', 'completed', 'cancelled']);

  let appointments;
  if (req.user.role === 'patient') {
    const params = [req.user.id];
    let statusClause = '';
    if (validStatuses.has(statusFilter)) {
      statusClause = ' AND a.status = ?';
      params.push(statusFilter);
    }
    appointments = db.prepare(
      `SELECT a.*, u.full_name AS doctor_name, u.email AS doctor_email,
              dp.specialization, dp.clinic_name
       FROM appointments a
       JOIN users u ON u.id = a.doctor_id
       LEFT JOIN doctor_profiles dp ON dp.user_id = a.doctor_id
       WHERE a.patient_id = ?${statusClause}
       ORDER BY a.appointment_date DESC, a.appointment_time DESC`
    ).all(...params);
  } else {
    const params = [req.user.id];
    let statusClause = '';
    if (validStatuses.has(statusFilter)) {
      statusClause = ' AND a.status = ?';
      params.push(statusFilter);
    }
    appointments = db.prepare(
      `SELECT a.*, u.full_name AS patient_name, u.email AS patient_email,
              pp.hearing_profile, ap.communication_profile, ap.live_captions,
              ap.text_to_speech, ap.high_contrast, ap.large_text, ap.visual_instructions
       FROM appointments a
       JOIN users u ON u.id = a.patient_id
       LEFT JOIN patient_profiles pp ON pp.user_id = a.patient_id
       LEFT JOIN accessibility_preferences ap ON ap.user_id = a.patient_id
       WHERE a.doctor_id = ?${statusClause}
       ORDER BY
         CASE WHEN a.status = 'pending' THEN 0 WHEN a.status = 'confirmed' THEN 1 ELSE 2 END,
         a.appointment_date ASC, a.appointment_time ASC`
    ).all(...params);
  }

  return res.json({ appointments });
});

// POST /api/appointments — patient requests an appointment
router.post('/', requireAuth, requireRole('patient'), (req, res) => {
  const doctorId = parsePositiveInt(req.body.doctor_id);
  const appointmentDate = cleanString(req.body.appointment_date, 20);
  const appointmentTime = cleanString(req.body.appointment_time, 10);
  const reason = cleanString(req.body.reason, 400);
  const requestedMode = cleanString(req.body.communication_mode, 80);
  const communicationMode = ALLOWED_COMM_MODES.has(requestedMode)
    ? requestedMode
    : 'Live Captions + Text';

  if (!doctorId) {
    return res.status(400).json({ error: 'Please select a valid doctor.' });
  }

  const doctor = db.prepare(
    `SELECT u.id, u.full_name, dp.is_accepting_patients
     FROM users u
     JOIN doctor_profiles dp ON dp.user_id = u.id
     WHERE u.id = ? AND u.role = 'doctor'`
  ).get(doctorId);

  if (!doctor) {
    return res.status(404).json({ error: 'Selected doctor was not found.' });
  }
  if (!doctor.is_accepting_patients) {
    return res.status(400).json({ error: 'This doctor is currently not accepting new appointments.' });
  }

  if (!isValidDate(appointmentDate)) {
    return res.status(400).json({ error: 'Please provide a valid date (YYYY-MM-DD).' });
  }
  if (!isValidTime(appointmentTime)) {
    return res.status(400).json({ error: 'Please provide a valid time (HH:MM).' });
  }
  if (!isFutureOrTodayDateTime(appointmentDate, appointmentTime)) {
    return res.status(400).json({ error: 'Appointment date and time must be in the future.' });
  }
  if (reason.length < 3) {
    return res.status(400).json({ error: 'Please describe the reason for your visit (at least 3 characters).' });
  }

  // Prevent double booking the exact same doctor slot
  const conflict = db.prepare(
    `SELECT id FROM appointments
     WHERE doctor_id = ? AND appointment_date = ? AND appointment_time = ?
       AND status IN ('pending', 'confirmed')`
  ).get(doctorId, appointmentDate, appointmentTime);

  if (conflict) {
    return res.status(409).json({
      error: 'That time slot is already requested or booked with this doctor. Please choose another time.',
    });
  }

  const result = db.prepare(
    `INSERT INTO appointments
     (patient_id, doctor_id, appointment_date, appointment_time, reason, communication_mode, status)
     VALUES (?, ?, ?, ?, ?, ?, 'pending')`
  ).run(req.user.id, doctorId, appointmentDate, appointmentTime, reason, communicationMode);

  const created = db.prepare(
    `SELECT a.*, u.full_name AS doctor_name, dp.specialization, dp.clinic_name
     FROM appointments a
     JOIN users u ON u.id = a.doctor_id
     LEFT JOIN doctor_profiles dp ON dp.user_id = a.doctor_id
     WHERE a.id = ?`
  ).get(Number(result.lastInsertRowid));

  const io = req.app.get('io');
  if (io) {
    io.to(`user:${doctorId}`).emit('appointment:updated', { appointment: created, action: 'created' });
  }

  return res.status(201).json({
    message: 'Appointment request submitted.',
    appointment: created,
  });
});

// PATCH /api/appointments/:id/status — doctor updates status (or patient cancels)
router.patch('/:id/status', requireAuth, (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid appointment ID.' });
  }

  const appointment = db.prepare('SELECT * FROM appointments WHERE id = ?').get(id);
  if (!appointment) {
    return res.status(404).json({ error: 'Appointment not found.' });
  }

  const newStatus = cleanString(req.body.status, 20).toLowerCase();
  const doctorNotes = req.body.doctor_notes !== undefined
    ? cleanString(req.body.doctor_notes, 500)
    : appointment.doctor_notes;

  if (req.user.role === 'patient') {
    if (appointment.patient_id !== req.user.id) {
      return res.status(403).json({ error: 'You are not authorized to modify this appointment.' });
    }
    if (newStatus !== 'cancelled') {
      return res.status(403).json({ error: 'Patients may only cancel their appointments.' });
    }
    if (!['pending', 'confirmed'].includes(appointment.status)) {
      return res.status(400).json({ error: `Cannot cancel an appointment that is already ${appointment.status}.` });
    }
  } else {
    if (appointment.doctor_id !== req.user.id) {
      return res.status(403).json({ error: 'You are not authorized to modify this appointment.' });
    }
    const allowedTransitions = {
      pending: ['confirmed', 'rejected', 'cancelled'],
      confirmed: ['completed', 'cancelled'],
      rejected: [],
      completed: [],
      cancelled: [],
    };
    const nextList = allowedTransitions[appointment.status] || [];
    if (!nextList.includes(newStatus)) {
      return res.status(400).json({
        error: `Cannot change appointment status from "${appointment.status}" to "${newStatus}".`,
      });
    }
  }

  db.prepare(
    `UPDATE appointments
     SET status = ?, doctor_notes = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(newStatus, req.user.role === 'doctor' ? doctorNotes : appointment.doctor_notes, id);

  const updated = db.prepare(
    `SELECT a.*, p.full_name AS patient_name, d.full_name AS doctor_name, dp.specialization
     FROM appointments a
     JOIN users p ON p.id = a.patient_id
     JOIN users d ON d.id = a.doctor_id
     LEFT JOIN doctor_profiles dp ON dp.user_id = a.doctor_id
     WHERE a.id = ?`
  ).get(id);

  const io = req.app.get('io');
  if (io) {
    io.to(`user:${updated.patient_id}`).emit('appointment:updated', { appointment: updated, action: 'status' });
    io.to(`user:${updated.doctor_id}`).emit('appointment:updated', { appointment: updated, action: 'status' });
  }

  return res.json({
    message: `Appointment marked as ${newStatus}.`,
    appointment: updated,
  });
});

// DELETE /api/appointments/:id — patient cancels their pending/confirmed appointment
router.delete('/:id', requireAuth, requireRole('patient'), (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid appointment ID.' });
  }

  const appointment = db.prepare('SELECT * FROM appointments WHERE id = ?').get(id);
  if (!appointment) {
    return res.status(404).json({ error: 'Appointment not found.' });
  }
  if (appointment.patient_id !== req.user.id) {
    return res.status(403).json({ error: 'You are not authorized to cancel this appointment.' });
  }
  if (!['pending', 'confirmed'].includes(appointment.status)) {
    return res.status(400).json({ error: `Cannot cancel an appointment that is already ${appointment.status}.` });
  }

  db.prepare(
    "UPDATE appointments SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?"
  ).run(id);

  const updated = db.prepare('SELECT * FROM appointments WHERE id = ?').get(id);

  const io = req.app.get('io');
  if (io) {
    io.to(`user:${updated.doctor_id}`).emit('appointment:updated', { appointment: updated, action: 'cancelled' });
  }

  return res.json({ message: 'Appointment cancelled.', appointment: updated });
});

module.exports = router;
