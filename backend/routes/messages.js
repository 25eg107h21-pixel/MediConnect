const express = require('express');
const { db, canDoctorAccessPatient } = require('../database');
const { requireAuth } = require('../middleware/auth');
const { cleanString, parsePositiveInt } = require('../services/validation');

const router = express.Router();

const ALLOWED_MESSAGE_TYPES = new Set(['text', 'caption_transcript', 'tts_message']);

// GET /api/messages/contacts — list eligible messaging partners for current user
router.get('/contacts', requireAuth, (req, res) => {
  let contacts;
  if (req.user.role === 'patient') {
    contacts = db.prepare(
      `SELECT u.id, u.full_name, u.role, dp.specialization, dp.clinic_name,
              (SELECT COUNT(*) FROM messages m
               WHERE m.sender_id = u.id AND m.receiver_id = ? AND m.is_read = 0) AS unread_count,
              (SELECT m.content FROM messages m
               WHERE (m.sender_id = u.id AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = u.id)
               ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message,
              (SELECT m.created_at FROM messages m
               WHERE (m.sender_id = u.id AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = u.id)
               ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_at
       FROM users u
       JOIN doctor_profiles dp ON dp.user_id = u.id
       WHERE u.role = 'doctor'
       ORDER BY (last_message_at IS NULL), last_message_at DESC, u.full_name ASC`
    ).all(req.user.id, req.user.id, req.user.id, req.user.id, req.user.id);
  } else {
    contacts = db.prepare(
      `SELECT DISTINCT u.id, u.full_name, u.role, pp.hearing_profile,
              ap.communication_profile,
              (SELECT COUNT(*) FROM messages m
               WHERE m.sender_id = u.id AND m.receiver_id = ? AND m.is_read = 0) AS unread_count,
              (SELECT m.content FROM messages m
               WHERE (m.sender_id = u.id AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = u.id)
               ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message,
              (SELECT m.created_at FROM messages m
               WHERE (m.sender_id = u.id AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = u.id)
               ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_at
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
       ORDER BY (last_message_at IS NULL), last_message_at DESC, u.full_name ASC`
    ).all(
      req.user.id, req.user.id, req.user.id, req.user.id, req.user.id,
      req.user.id, req.user.id, req.user.id, req.user.id
    );
  }

  return res.json({ contacts });
});

// GET /api/messages/conversation/:partnerId — retrieve message history between current user and partner
router.get('/conversation/:partnerId', requireAuth, (req, res) => {
  const partnerId = parsePositiveInt(req.params.partnerId);
  if (!partnerId) {
    return res.status(400).json({ error: 'Invalid conversation partner ID.' });
  }

  const partner = db.prepare('SELECT id, role, full_name FROM users WHERE id = ?').get(partnerId);
  if (!partner || partner.role === req.user.role) {
    return res.status(404).json({ error: 'Conversation partner not found.' });
  }

  // Doctors can only open conversations with patients who have an established relationship
  if (req.user.role === 'doctor' && !canDoctorAccessPatient(req.user.id, partnerId)) {
    return res.status(403).json({
      error: 'You are not authorized to view messages with this patient.',
    });
  }

  const messages = db.prepare(
    `SELECT m.id, m.sender_id, m.receiver_id, m.appointment_id, m.content,
            m.message_type, m.is_read, m.created_at,
            s.full_name AS sender_name, s.role AS sender_role
     FROM messages m
     JOIN users s ON s.id = m.sender_id
     WHERE (m.sender_id = ? AND m.receiver_id = ?)
        OR (m.sender_id = ? AND m.receiver_id = ?)
     ORDER BY m.created_at ASC, m.id ASC`
  ).all(req.user.id, partnerId, partnerId, req.user.id);

  // Mark incoming messages as read
  db.prepare(
    'UPDATE messages SET is_read = 1 WHERE sender_id = ? AND receiver_id = ? AND is_read = 0'
  ).run(partnerId, req.user.id);

  return res.json({
    partner,
    messages: messages.map((m) => ({ ...m, is_read: Boolean(m.is_read) })),
  });
});

// POST /api/messages — send a message to a doctor/patient
router.post('/', requireAuth, (req, res) => {
  const receiverId = parsePositiveInt(req.body.receiver_id);
  const content = cleanString(req.body.content, 2000);
  const rawType = cleanString(req.body.message_type, 30);
  const messageType = ALLOWED_MESSAGE_TYPES.has(rawType) ? rawType : 'text';
  const appointmentId = req.body.appointment_id ? parsePositiveInt(req.body.appointment_id) : null;

  if (!receiverId) {
    return res.status(400).json({ error: 'Please select a recipient.' });
  }
  if (!content) {
    return res.status(400).json({ error: 'Message content cannot be empty.' });
  }

  const receiver = db.prepare('SELECT id, role, full_name FROM users WHERE id = ?').get(receiverId);
  if (!receiver) {
    return res.status(404).json({ error: 'Recipient not found.' });
  }
  if (receiver.role === req.user.role) {
    return res.status(400).json({ error: 'Messages must be between a patient and a doctor.' });
  }

  if (req.user.role === 'doctor' && !canDoctorAccessPatient(req.user.id, receiverId)) {
    return res.status(403).json({
      error: 'You can only message patients connected to your practice via appointments or prior contact.',
    });
  }

  if (appointmentId) {
    const appt = db.prepare(
      'SELECT id, patient_id, doctor_id FROM appointments WHERE id = ?'
    ).get(appointmentId);
    if (!appt || !((appt.patient_id === req.user.id && appt.doctor_id === receiverId) ||
                  (appt.doctor_id === req.user.id && appt.patient_id === receiverId))) {
      return res.status(403).json({ error: 'Invalid appointment reference for this conversation.' });
    }
  }

  const result = db.prepare(
    `INSERT INTO messages (sender_id, receiver_id, appointment_id, content, message_type)
     VALUES (?, ?, ?, ?, ?)`
  ).run(req.user.id, receiverId, appointmentId, content, messageType);

  const saved = db.prepare(
    `SELECT m.id, m.sender_id, m.receiver_id, m.appointment_id, m.content,
            m.message_type, m.is_read, m.created_at,
            s.full_name AS sender_name, s.role AS sender_role
     FROM messages m
     JOIN users s ON s.id = m.sender_id
     WHERE m.id = ?`
  ).get(Number(result.lastInsertRowid));

  const payload = { ...saved, is_read: Boolean(saved.is_read) };

  const io = req.app.get('io');
  if (io) {
    io.to(`user:${receiverId}`).emit('message:new', payload);
    io.to(`user:${req.user.id}`).emit('message:new', payload);
  }

  return res.status(201).json({
    message: 'Message sent.',
    data: payload,
  });
});

module.exports = router;
