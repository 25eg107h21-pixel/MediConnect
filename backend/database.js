const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const defaultDbPath = path.join(__dirname, '..', 'database', 'mediconnect.sqlite');
const resolvedDbPath = process.env.DB_PATH
  ? path.resolve(path.join(__dirname, '..'), process.env.DB_PATH)
  : defaultDbPath;

const dbDir = path.dirname(resolvedDbPath);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new DatabaseSync(resolvedDbPath);

// Enable relational integrity and reliable concurrent reads
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role TEXT NOT NULL CHECK(role IN ('patient', 'doctor')),
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS patient_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE,
      date_of_birth TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      emergency_contact TEXT DEFAULT '',
      hearing_profile TEXT DEFAULT 'Deaf',
      preferred_language TEXT DEFAULT 'English',
      notes TEXT DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS doctor_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE,
      specialization TEXT NOT NULL,
      license_number TEXT DEFAULT '',
      clinic_name TEXT DEFAULT '',
      experience_years INTEGER DEFAULT 0,
      bio TEXT DEFAULT '',
      consultation_hours TEXT DEFAULT 'Mon-Fri, 09:00 - 17:00',
      is_accepting_patients INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS accessibility_preferences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE,
      communication_profile TEXT NOT NULL DEFAULT 'live_captions'
        CHECK(communication_profile IN ('live_captions', 'text_only', 'tts_assisted', 'visual_first', 'tactile_high_contrast')),
      live_captions INTEGER NOT NULL DEFAULT 1,
      text_communication INTEGER NOT NULL DEFAULT 1,
      text_to_speech INTEGER NOT NULL DEFAULT 1,
      large_text INTEGER NOT NULL DEFAULT 0,
      high_contrast INTEGER NOT NULL DEFAULT 0,
      visual_instructions INTEGER NOT NULL DEFAULT 1,
      speech_rate REAL NOT NULL DEFAULT 1.0,
      preferred_voice TEXT DEFAULT '',
      captions_font_size TEXT NOT NULL DEFAULT 'normal'
        CHECK(captions_font_size IN ('normal', 'large', 'xlarge')),
      reduced_motion INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      appointment_date TEXT NOT NULL,
      appointment_time TEXT NOT NULL,
      reason TEXT NOT NULL,
      communication_mode TEXT NOT NULL DEFAULT 'Live Captions + Text',
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'confirmed', 'rejected', 'completed', 'cancelled')),
      doctor_notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (patient_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (doctor_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_appointments_patient ON appointments(patient_id, appointment_date);
    CREATE INDEX IF NOT EXISTS idx_appointments_doctor ON appointments(doctor_id, appointment_date);

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id INTEGER NOT NULL,
      receiver_id INTEGER NOT NULL,
      appointment_id INTEGER,
      content TEXT NOT NULL,
      message_type TEXT NOT NULL DEFAULT 'text'
        CHECK(message_type IN ('text', 'caption_transcript', 'tts_message')),
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(sender_id, receiver_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_messages_receiver ON messages(receiver_id, is_read);

    CREATE TABLE IF NOT EXISTS medical_instructions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doctor_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      appointment_id INTEGER,
      title TEXT NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('medication', 'procedure', 'followup', 'post_consultation', 'general')),
      summary TEXT NOT NULL,
      steps_json TEXT NOT NULL,
      warnings TEXT DEFAULT '',
      follow_up_date TEXT DEFAULT '',
      is_sample INTEGER NOT NULL DEFAULT 0,
      acknowledged_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (doctor_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (patient_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_instructions_patient ON medical_instructions(patient_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_instructions_doctor ON medical_instructions(doctor_id, created_at);

    CREATE TABLE IF NOT EXISTS revoked_tokens (
      jti TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    );
  `);

  // Clean up expired revoked tokens
  const nowSec = Math.floor(Date.now() / 1000);
  db.prepare('DELETE FROM revoked_tokens WHERE expires_at < ?').run(nowSec);
}

// Helper: does doctor have an active/historical care relationship with patient?
function canDoctorAccessPatient(doctorId, patientId) {
  const appt = db.prepare(
    'SELECT id FROM appointments WHERE doctor_id = ? AND patient_id = ? LIMIT 1'
  ).get(doctorId, patientId);
  if (appt) return true;

  const msg = db.prepare(
    'SELECT id FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?) LIMIT 1'
  ).get(doctorId, patientId, patientId, doctorId);
  if (msg) return true;

  const inst = db.prepare(
    'SELECT id FROM medical_instructions WHERE doctor_id = ? AND patient_id = ? LIMIT 1'
  ).get(doctorId, patientId);
  return Boolean(inst);
}

function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

initDatabase();

module.exports = {
  db,
  dbPath: resolvedDbPath,
  initDatabase,
  canDoctorAccessPatient,
  transaction,
};
