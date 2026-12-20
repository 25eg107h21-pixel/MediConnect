require('dotenv').config();
const bcrypt = require('bcryptjs');
const { db, transaction } = require('./database');

function futureDateString(daysFromNow) {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return d.toISOString().slice(0, 10);
}

function pastDateString(daysAgo) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

function ensureUser({ role, fullName, email, password, profile, preferences }) {
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    return existing.id;
  }

  const hash = bcrypt.hashSync(password, 10);
  const res = db.prepare(
    'INSERT INTO users (role, full_name, email, password_hash) VALUES (?, ?, ?, ?)'
  ).run(role, fullName, email, hash);
  const userId = Number(res.lastInsertRowid);

  if (role === 'patient') {
    db.prepare(
      `INSERT INTO patient_profiles
       (user_id, date_of_birth, phone, emergency_contact, hearing_profile, preferred_language, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      userId,
      profile.date_of_birth || '',
      profile.phone || '',
      profile.emergency_contact || '',
      profile.hearing_profile || 'Deaf',
      profile.preferred_language || 'English',
      profile.notes || ''
    );
  } else {
    db.prepare(
      `INSERT INTO doctor_profiles
       (user_id, specialization, license_number, clinic_name, experience_years, bio, consultation_hours, is_accepting_patients)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
    ).run(
      userId,
      profile.specialization,
      profile.license_number || '',
      profile.clinic_name || '',
      profile.experience_years || 0,
      profile.bio || '',
      profile.consultation_hours || 'Mon-Fri, 09:00 - 17:00'
    );
  }

  db.prepare(
    `INSERT INTO accessibility_preferences
     (user_id, communication_profile, live_captions, text_communication, text_to_speech,
      large_text, high_contrast, visual_instructions, speech_rate, captions_font_size)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    userId,
    preferences.communication_profile || 'live_captions',
    preferences.live_captions ?? 1,
    preferences.text_communication ?? 1,
    preferences.text_to_speech ?? 1,
    preferences.large_text ?? 0,
    preferences.high_contrast ?? 0,
    preferences.visual_instructions ?? 1,
    preferences.speech_rate ?? 1.0,
    preferences.captions_font_size || 'normal'
  );

  return userId;
}

function seedDemoData() {
  transaction(() => {
    const patient1Id = ensureUser({
      role: 'patient',
      fullName: 'Elena Vance (Demo)',
      email: 'patient.demo@mediconnect.local',
      password: 'PatientDemo123!',
      profile: {
        date_of_birth: '1992-06-14',
        phone: '555-0142',
        emergency_contact: 'Jordan Vance (555-0149)',
        hearing_profile: 'Deaf',
        preferred_language: 'English (Captions / Written)',
        notes: 'Fictional demo account. Prefers clear written summaries and step-by-step visual care cards.',
      },
      preferences: {
        communication_profile: 'live_captions',
        live_captions: 1,
        text_communication: 1,
        text_to_speech: 1,
        large_text: 0,
        high_contrast: 0,
        visual_instructions: 1,
        speech_rate: 1.0,
        captions_font_size: 'large',
      },
    });

    const patient2Id = ensureUser({
      role: 'patient',
      fullName: 'Marcus Hale (Demo)',
      email: 'hardofhearing.demo@mediconnect.local',
      password: 'PatientDemo123!',
      profile: {
        date_of_birth: '1978-11-03',
        phone: '555-0178',
        emergency_contact: 'Nina Hale (555-0179)',
        hearing_profile: 'Hard of Hearing',
        preferred_language: 'English',
        notes: 'Fictional demo account. Benefits from high-contrast text and slower TTS playback.',
      },
      preferences: {
        communication_profile: 'visual_first',
        live_captions: 1,
        text_communication: 1,
        text_to_speech: 1,
        large_text: 1,
        high_contrast: 0,
        visual_instructions: 1,
        speech_rate: 0.9,
        captions_font_size: 'xlarge',
      },
    });

    const doctor1Id = ensureUser({
      role: 'doctor',
      fullName: 'Dr. Priya Nair (Demo)',
      email: 'doctor.demo@mediconnect.local',
      password: 'DoctorDemo123!',
      profile: {
        specialization: 'Cardiology',
        license_number: 'DEMO-CARD-1042',
        clinic_name: 'Harborview Heart Clinic (Demo)',
        experience_years: 11,
        bio: 'Fictional demo clinician focused on accessible, caption-supported cardiovascular consultations and plain-language follow-up guides.',
        consultation_hours: 'Mon-Fri, 09:00 - 16:30',
      },
      preferences: {
        communication_profile: 'live_captions',
        live_captions: 1,
        text_communication: 1,
        text_to_speech: 1,
        visual_instructions: 1,
        captions_font_size: 'normal',
      },
    });

    const doctor2Id = ensureUser({
      role: 'doctor',
      fullName: 'Dr. David Brooks (Demo)',
      email: 'primarycare.demo@mediconnect.local',
      password: 'DoctorDemo123!',
      profile: {
        specialization: 'Primary Care & Internal Medicine',
        license_number: 'DEMO-PC-2088',
        clinic_name: 'Oakridge Community Health (Demo)',
        experience_years: 9,
        bio: 'Fictional demo primary care physician specializing in inclusive communication workflows and structured visual instructions.',
        consultation_hours: 'Mon-Sat, 08:30 - 15:00',
      },
      preferences: {
        communication_profile: 'text_only',
        live_captions: 1,
        text_communication: 1,
        text_to_speech: 1,
        visual_instructions: 1,
        captions_font_size: 'normal',
      },
    });

    // Seed sample appointments only if none exist yet
    const apptCount = db.prepare('SELECT COUNT(*) AS count FROM appointments').get().count;
    let confirmedApptId = null;

    if (apptCount === 0) {
      const a1 = db.prepare(
        `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, reason, communication_mode, status, doctor_notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        patient1Id,
        doctor1Id,
        futureDateString(2),
        '10:30',
        'Follow-up consultation to review blood pressure log and medication schedule.',
        'Live Captions + Text',
        'confirmed',
        'Live captioning workspace ready. Please bring your weekly home reading log.'
      );
      confirmedApptId = Number(a1.lastInsertRowid);

      db.prepare(
        `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, reason, communication_mode, status, doctor_notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        patient1Id,
        doctor2Id,
        futureDateString(5),
        '14:00',
        'Routine annual wellness check and communication preference review.',
        'Visual Instructions First',
        'pending',
        ''
      );

      db.prepare(
        `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, reason, communication_mode, status, doctor_notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        patient1Id,
        doctor1Id,
        pastDateString(14),
        '09:30',
        'Initial cardiology consultation and baseline heart rhythm check.',
        'Live Captions + Text',
        'completed',
        'Shared sample medication timing guide and follow-up care checklist.'
      );

      db.prepare(
        `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, reason, communication_mode, status, doctor_notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        patient2Id,
        doctor1Id,
        futureDateString(3),
        '11:15',
        'Routine check-up for mild fatigue; prefers large-text visual summary.',
        'High-Contrast / Tactile-Friendly',
        'pending',
        ''
      );
    }

    // Seed sample messages only if none exist yet
    const msgCount = db.prepare('SELECT COUNT(*) AS count FROM messages').get().count;
    if (msgCount === 0) {
      db.prepare(
        `INSERT INTO messages (sender_id, receiver_id, appointment_id, content, message_type, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, datetime('now', '-2 hours'))`
      ).run(
        doctor1Id,
        patient1Id,
        confirmedApptId,
        'Hello Elena! Looking forward to our upcoming visit. Live captions and written follow-up notes will be ready for our conversation.',
        'text',
        1
      );

      db.prepare(
        `INSERT INTO messages (sender_id, receiver_id, appointment_id, content, message_type, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, datetime('now', '-95 minutes'))`
      ).run(
        patient1Id,
        doctor1Id,
        confirmedApptId,
        'Thank you, Dr. Nair! Could you also share the step-by-step preparation checklist before the appointment?',
        'tts_message',
        1
      );

      db.prepare(
        `INSERT INTO messages (sender_id, receiver_id, appointment_id, content, message_type, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, datetime('now', '-70 minutes'))`
      ).run(
        doctor1Id,
        patient1Id,
        confirmedApptId,
        'Of course — I have shared a visual instruction card in your Medical Instructions tab covering what to expect and what to bring.',
        'text',
        0
      );
    }

    // Seed sample visual medical instructions only if none exist yet
    const instCount = db.prepare('SELECT COUNT(*) AS count FROM medical_instructions').get().count;
    if (instCount === 0) {
      db.prepare(
        `INSERT INTO medical_instructions
         (doctor_id, patient_id, appointment_id, title, category, summary, steps_json, warnings, follow_up_date, is_sample)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      ).run(
        doctor1Id,
        patient1Id,
        confirmedApptId,
        'Daily Wellness & Medication Routine (Sample)',
        'medication',
        'Sample visual demonstration card showing how daily timing instructions can be organized clearly with icons and plain language. Not an actual prescription.',
        JSON.stringify([
          {
            icon: 'food',
            title: 'Morning Dose Timing',
            detail: 'Take prescribed morning medication with breakfast and a full glass of water.',
            timing: '8:00 AM',
          },
          {
            icon: 'water',
            title: 'Stay Hydrated',
            detail: 'Drink water regularly throughout the day unless your clinician specifies a fluid limit.',
            timing: 'All Day',
          },
          {
            icon: 'pill',
            title: 'Evening Dose Timing',
            detail: 'Take prescribed evening medication with dinner at roughly the same time each day.',
            timing: '7:00 PM',
          },
          {
            icon: 'clipboard',
            title: 'Track Symptoms',
            detail: 'Write down any dizziness, fatigue, or missed doses to share in your next visit.',
            timing: 'Before Bed',
          },
        ]),
        'SAMPLE DATA ONLY — Do not follow as personal medical advice. Always follow your licensed clinician’s exact prescription label.',
        futureDateString(14)
      );

      db.prepare(
        `INSERT INTO medical_instructions
         (doctor_id, patient_id, appointment_id, title, category, summary, steps_json, warnings, follow_up_date, is_sample)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      ).run(
        doctor1Id,
        patient1Id,
        confirmedApptId,
        'Preparing for a Routine Echocardiogram (Sample)',
        'procedure',
        'A plain-language visual overview explaining what typically happens during a non-invasive ultrasound check of the heart.',
        JSON.stringify([
          {
            icon: 'calendar',
            title: 'Check In Early',
            detail: 'Arrive 15 minutes before your scheduled slot. Confirm your caption or written-note preference at reception.',
            timing: '15 min before',
          },
          {
            icon: 'check',
            title: 'Comfortable Clothing',
            detail: 'Wear a two-piece outfit so it is easy to access the chest area or change into a clinic gown.',
            timing: 'Before visit',
          },
          {
            icon: 'heart',
            title: 'During the Ultrasound',
            detail: 'Cool gel is placed on the skin and a small wand moves gently across the chest to record images. The room may be dimmed.',
            timing: '~20 minutes',
          },
          {
            icon: 'eye',
            title: 'Written Summary Review',
            detail: 'Ask your care team to provide next steps and expected result timelines in writing inside MediConnect.',
            timing: 'After scan',
          },
        ]),
        'SAMPLE EDUCATIONAL GUIDE — Confirm specific preparation rules directly with your imaging clinic.',
        futureDateString(2)
      );

      db.prepare(
        `INSERT INTO medical_instructions
         (doctor_id, patient_id, appointment_id, title, category, summary, steps_json, warnings, follow_up_date, is_sample)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      ).run(
        doctor1Id,
        patient1Id,
        null,
        'Post-Consultation Follow-Up Plan (Sample)',
        'followup',
        'Clear timeline of next check-ins and how to reach the care team asynchronously using accessible messaging.',
        JSON.stringify([
          {
            icon: 'clipboard',
            title: 'Review Visit Notes',
            detail: 'Read your written consultation summary and tap "Mark as Reviewed" once everything is clear.',
            timing: 'Today',
          },
          {
            icon: 'calendar',
            title: '2-Week Check-In',
            detail: 'Schedule or confirm your follow-up consultation through the Appointments tab.',
            timing: 'In 2 weeks',
          },
          {
            icon: 'phone',
            title: 'Questions Between Visits',
            detail: 'Send non-urgent questions via MediConnect Messages so you can read replies at your own pace.',
            timing: 'Anytime',
          },
        ]),
        'Not for medical emergencies. For urgent or life-threatening symptoms, contact your local emergency services immediately.',
        futureDateString(14)
      );
    }
  });
}

if (require.main === module) {
  seedDemoData();
  console.log('[MediConnect] Demo database seeded successfully.');
  console.log('  Patient demo: patient.demo@mediconnect.local / PatientDemo123!');
  console.log('  Doctor demo:  doctor.demo@mediconnect.local / DoctorDemo123!');
}

module.exports = { seedDemoData };
