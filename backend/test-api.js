// Automated verification script for MediConnect REST API, Auth, RBAC, and SQLite persistence
// Run with: npm test (requires server NOT running on the same ephemeral port, starts its own test instance)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDb = path.join(os.tmpdir(), `mediconnect-test-${Date.now()}.sqlite`);
process.env.DB_PATH = tempDb;
process.env.JWT_SECRET = 'test-secret-key-for-automated-verification-only-12345';
process.env.SEED_DEMO_DATA = 'true';

const { server } = require('./server');
const { db } = require('./database');

async function req(baseUrl, urlPath, options = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  let body = {};
  try {
    body = await res.json();
  } catch {
    body = {};
  }
  return { status: res.status, body };
}

async function runTests() {
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  let passed = 0;

  async function test(name, fn) {
    try {
      await fn();
      passed++;
      console.log(`  PASS  ${name}`);
    } catch (err) {
      console.error(`  FAIL  ${name}`);
      console.error('       ', err.message);
      throw err;
    }
  }

  try {
    console.log(`\nRunning MediConnect API tests against ${baseUrl}\n`);

    await test('Health endpoint returns ok', async () => {
      const r = await req(baseUrl, '/api/health');
      assert.equal(r.status, 200);
      assert.equal(r.body.status, 'ok');
    });

    await test('Landing page HTML is served at /', async () => {
      const res = await fetch(`${baseUrl}/`);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.ok(html.includes('MediConnect'));
      assert.ok(html.includes('landing-integration.js'));
    });

    await test('Unauthenticated access to protected route returns 401', async () => {
      const r = await req(baseUrl, '/api/appointments');
      assert.equal(r.status, 401);
    });

    let patientToken = '';
    let doctorToken = '';
    let patientId = 0;
    let doctorId = 0;
    let otherPatientToken = '';
    let otherDoctorToken = '';

    await test('Demo patient login succeeds', async () => {
      const r = await req(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'patient.demo@mediconnect.local', password: 'PatientDemo123!' }),
      });
      assert.equal(r.status, 200);
      assert.equal(r.body.user.role, 'patient');
      assert.ok(r.body.token);
      patientToken = r.body.token;
      patientId = r.body.user.id;
    });

    await test('Demo doctor login succeeds', async () => {
      const r = await req(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'doctor.demo@mediconnect.local', password: 'DoctorDemo123!' }),
      });
      assert.equal(r.status, 200);
      assert.equal(r.body.user.role, 'doctor');
      assert.ok(r.body.token);
      doctorToken = r.body.token;
      doctorId = r.body.user.id;
    });

    await test('Invalid login rejected with 401', async () => {
      const r = await req(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'patient.demo@mediconnect.local', password: 'WrongPassword!' }),
      });
      assert.equal(r.status, 401);
    });

    await test('New patient registration & validation works', async () => {
      const bad = await req(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ role: 'patient', full_name: 'A', email: 'bad', password: 'short' }),
      });
      assert.equal(bad.status, 400);

      const good = await req(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          role: 'patient',
          full_name: 'Test Patient One',
          email: 'test.patient1@mediconnect.local',
          password: 'SecurePassword123!',
          hearing_profile: 'DeafBlind',
        }),
      });
      assert.equal(good.status, 201);
      assert.equal(good.body.user.role, 'patient');
      otherPatientToken = good.body.token;
    });

    await test('New doctor registration requires specialization', async () => {
      const bad = await req(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          role: 'doctor',
          full_name: 'Dr. Test',
          email: 'dr.nospec@mediconnect.local',
          password: 'SecurePassword123!',
        }),
      });
      assert.equal(bad.status, 400);

      const good = await req(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          role: 'doctor',
          full_name: 'Dr. Test Two',
          email: 'dr.test2@mediconnect.local',
          password: 'SecurePassword123!',
          specialization: 'Neurology',
        }),
      });
      assert.equal(good.status, 201);
      otherDoctorToken = good.body.token;
    });

    await test('Role-based access control prevents patient calling doctor routes', async () => {
      const r = await req(baseUrl, '/api/doctors/patients', {
        headers: { Authorization: `Bearer ${patientToken}` },
      });
      assert.equal(r.status, 403);
    });

    await test('Role-based access control prevents doctor viewing unrelated patient', async () => {
      const r = await req(baseUrl, `/api/doctors/patients/${patientId}/preferences`, {
        headers: { Authorization: `Bearer ${otherDoctorToken}` },
      });
      assert.equal(r.status, 403);
    });

    await test('Patient updates and retrieves accessibility preferences', async () => {
      const put = await req(baseUrl, '/api/patients/preferences', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${patientToken}` },
        body: JSON.stringify({
          communication_profile: 'tactile_high_contrast',
          large_text: true,
          high_contrast: true,
          captions_font_size: 'xlarge',
          speech_rate: 0.8,
        }),
      });
      assert.equal(put.status, 200);
      assert.equal(put.body.preferences.high_contrast, true);
      assert.equal(put.body.preferences.captions_font_size, 'xlarge');

      const get = await req(baseUrl, '/api/patients/preferences', {
        headers: { Authorization: `Bearer ${patientToken}` },
      });
      assert.equal(get.status, 200);
      assert.equal(get.body.preferences.large_text, true);
    });

    let createdApptId = 0;
    await test('Patient requests appointment and doctor accepts it', async () => {
      const future = new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10);
      const created = await req(baseUrl, '/api/appointments', {
        method: 'POST',
        headers: { Authorization: `Bearer ${patientToken}` },
        body: JSON.stringify({
          doctor_id: doctorId,
          appointment_date: future,
          appointment_time: '15:00',
          reason: 'Verify live captions appointment flow',
          communication_mode: 'Live Captions + Text',
        }),
      });
      assert.equal(created.status, 201);
      createdApptId = created.body.appointment.id;

      // Double booking conflict rejected
      const conflict = await req(baseUrl, '/api/appointments', {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherPatientToken}` },
        body: JSON.stringify({
          doctor_id: doctorId,
          appointment_date: future,
          appointment_time: '15:00',
          reason: 'Conflicting booking attempt',
        }),
      });
      assert.equal(conflict.status, 409);

      // Patient cannot confirm own appointment
      const forbid = await req(baseUrl, `/api/appointments/${createdApptId}/status`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${patientToken}` },
        body: JSON.stringify({ status: 'confirmed' }),
      });
      assert.equal(forbid.status, 403);

      // Doctor confirms appointment
      const confirmed = await req(baseUrl, `/api/appointments/${createdApptId}/status`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${doctorToken}` },
        body: JSON.stringify({ status: 'confirmed', doctor_notes: 'Captions ready' }),
      });
      assert.equal(confirmed.status, 200);
      assert.equal(confirmed.body.appointment.status, 'confirmed');
    });

    await test('Patient and doctor exchange persistent messages', async () => {
      const sent = await req(baseUrl, '/api/messages', {
        method: 'POST',
        headers: { Authorization: `Bearer ${patientToken}` },
        body: JSON.stringify({
          receiver_id: doctorId,
          content: 'Hello doctor, testing TTS message persistence.',
          message_type: 'tts_message',
        }),
      });
      assert.equal(sent.status, 201);

      const reply = await req(baseUrl, '/api/messages', {
        method: 'POST',
        headers: { Authorization: `Bearer ${doctorToken}` },
        body: JSON.stringify({
          receiver_id: patientId,
          content: 'Received! Captioning is ready for our visit.',
          message_type: 'caption_transcript',
        }),
      });
      assert.equal(reply.status, 201);

      const history = await req(baseUrl, `/api/messages/conversation/${doctorId}`, {
        headers: { Authorization: `Bearer ${patientToken}` },
      });
      assert.equal(history.status, 200);
      assert.ok(history.body.messages.some((m) => m.content.includes('testing TTS message')));
      assert.ok(history.body.messages.some((m) => m.content.includes('Captioning is ready')));
    });

    await test('Doctor shares and edits visual instruction; patient acknowledges it', async () => {
      const created = await req(baseUrl, '/api/instructions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${doctorToken}` },
        body: JSON.stringify({
          patient_id: patientId,
          title: 'Automated Test Visual Guide',
          category: 'followup',
          summary: 'Plain language follow-up steps for testing.',
          steps: [
            { icon: 'calendar', title: 'Step A', detail: 'Check schedule in portal.', timing: 'Day 1' },
            { icon: 'check', title: 'Step B', detail: 'Confirm written summary.', timing: 'Day 2' },
          ],
          warnings: 'Sample test note only.',
        }),
      });
      assert.equal(created.status, 201);
      const instId = created.body.instruction.id;

      const updated = await req(baseUrl, `/api/instructions/${instId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${doctorToken}` },
        body: JSON.stringify({ title: 'Updated Visual Guide' }),
      });
      assert.equal(updated.status, 200);
      assert.equal(updated.body.instruction.title, 'Updated Visual Guide');

      const ack = await req(baseUrl, `/api/instructions/${instId}/acknowledge`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${patientToken}` },
      });
      assert.equal(ack.status, 200);
      assert.ok(ack.body.instruction.acknowledged_at);
    });

    await test('Logout revokes JWT token server-side', async () => {
      const out = await req(baseUrl, '/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherPatientToken}` },
      });
      assert.equal(out.status, 200);

      const after = await req(baseUrl, '/api/auth/me', {
        headers: { Authorization: `Bearer ${otherPatientToken}` },
      });
      assert.equal(after.status, 401);
    });

    console.log(`\nAll ${passed} automated API verification tests PASSED.\n`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try { db.close(); } catch {}
    for (const suffix of ['', '-wal', '-shm']) {
      const f = `${tempDb}${suffix}`;
      if (fs.existsSync(f)) {
        try { fs.unlinkSync(f); } catch {}
      }
    }
  }
}

runTests().catch(() => {
  process.exit(1);
});
