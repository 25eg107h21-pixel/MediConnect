# MediConnect — Accessible Healthcare Communication Platform

**INNOVATEX Health Tech Hackathon Prototype**  
Problem Statement: *Vital Signs: Healthcare Access for Deaf, DeafBlind, and Hard of Hearing Patients*

> **Prototype Disclaimer:** MediConnect is a hackathon prototype using **fictional demonstration data only**. It is **not** intended for emergency medical communication, clinical diagnosis, or automated prescribing. It does **not** claim HIPAA compliance, end-to-end encryption, or production-grade medical certification.

---

## Key Design Constraint: Existing Landing Page Preserved

The original landing page (`mediconnect-landing-page (1).html`) is preserved visually verbatim:
- **Exact original copy untouched:** `mediconnect-landing-page (1).html` (root)
- **Dedicated backup:** `backup/mediconnect-landing-page.original.html`
- **Served landing page:** `frontend/index.html` — visually identical (same color palette, typography, spacing, logo, sections, headings, animations, and responsive design), with only `frontend/js/landing-integration.js` added to connect existing CTAs and demo interactions to the real backend and browser Text-to-Speech API.

---

## Implemented Features

1. **Authentication & Role-Based Access Control**
   - Patient and Doctor registration & login with `bcryptjs` password hashing.
   - JWT authentication (`jsonwebtoken`) with server-side token revocation on logout.
   - Separate Patient and Doctor dashboards; unauthorized role/resource requests return `403`.
   - Doctors can only access patients linked to their practice via appointments, messages, or shared care instructions.
2. **Real-Time Speech-to-Text (Web Speech API)**
   - Live microphone Start / Stop controls, interim and final caption display, language selector, Clear Transcript, and quick caption text sizing.
   - Permission denial and unsupported-browser handling with a **typed-text fallback**.
   - **No hardcoded sentences** pretending to be live speech recognition.
3. **Text-to-Speech (SpeechSynthesis API)**
   - Patient types a message and clicks **Speak Aloud**; includes Stop Speaking, voice selection, and speaking-rate slider.
   - Quick phrases and direct integration to send spoken messages into the Doctor conversation.
4. **Patient–Doctor Messaging (Socket.IO + SQLite + Polling Fallback)**
   - Persistent two-way conversation history with sender names, timestamps, unread counts, message type tags (`Live Captions`, `Text-to-Speech`), and typing indicators.
   - Optional live caption relay from Doctor mic to Patient caption box via Socket.IO.
   - Automatic polling fallback if real-time socket connectivity drops.
5. **Appointment Management**
   - Patients view available doctors, request appointments with validated future date/time & preferred communication mode, track status, and cancel permitted appointments.
   - Double-booking conflict prevention (`409 Conflict`).
   - Doctors review requests alongside each patient's communication preferences, and accept, reject, complete, or cancel appointments.
6. **Visual Medical Instructions**
   - Doctors create, edit, and share structured step-by-step care cards (medication schedules, procedure preparation, follow-up care, post-consultation guides) with SVG icons, timing labels, plain-language summaries, and safety notes.
   - Patients view guides clearly and click **Mark as Reviewed**.
7. **Database-Backed Accessibility Preferences**
   - Saved per user in SQLite and applied immediately upon login:
     - Communication profile (Live Captions, Text-Based, TTS Assisted, Visual Instructions First, High-Contrast / Tactile-Friendly)
     - Live captions, text communication, TTS, and visual instruction toggles
     - Large Text mode, High-Contrast mode, Reduced Motion mode
     - Caption font size (`normal`, `large`, `xlarge`) and default TTS speaking rate

---

## Project Structure

```text
medi connect/
├── backup/
│   └── mediconnect-landing-page.original.html   # Byte-for-byte backup of original HTML
├── mediconnect-landing-page (1).html            # Original file kept untouched
├── frontend/
│   ├── index.html                               # Preserved landing page wired to backend
│   ├── auth.html                                # Login & Registration portal
│   ├── patient-dashboard.html                   # Patient Dashboard
│   ├── doctor-dashboard.html                    # Doctor Dashboard
│   ├── css/
│   │   └── app.css                              # Shared brand & accessibility styles
│   └── js/
│       ├── api.js                               # API client, session, RBAC, toast, icons
│       ├── speech.js                            # Web Speech API + SpeechSynthesis helpers
│       ├── landing-integration.js               # Connects landing page CTAs & demo UI
│       ├── auth.js                              # Login/Register logic
│       ├── patient-dashboard.js                 # Patient dashboard logic
│       └── doctor-dashboard.js                  # Doctor dashboard logic
├── backend/
│   ├── server.js                                # Express + Socket.IO + static hosting
│   ├── database.js                              # SQLite schema (node:sqlite) & helpers
│   ├── seed.js                                  # Idempotent fictional demo seed data
│   ├── test-api.js                              # Automated REST & RBAC test suite
│   ├── middleware/
│   │   └── auth.js                              # JWT & role-based access middleware
│   ├── routes/
│   │   ├── auth.js
│   │   ├── patients.js
│   │   ├── doctors.js
│   │   ├── appointments.js
│   │   ├── messages.js
│   │   └── instructions.js
│   └── services/
│       └── validation.js                        # Input validation & sanitization
├── database/
│   └── mediconnect.sqlite                       # Created automatically on first run
├── .env.example
├── .gitignore
└── package.json
```

---

## Installation & Startup Instructions

### Prerequisites
- **Node.js v22.5+ (LTS recommended)** — uses Node's built-in `node:sqlite` (`DatabaseSync`), so no C++ compiler / native build tools are required on Windows.

### Setup
```bash
# 1. Copy environment template and set a strong JWT_SECRET
copy .env.example .env

# 2. Install dependencies
npm install

# 3. Start the server (auto-initializes SQLite database & seeds fictional demo data)
npm start
```

Open in **Google Chrome** or **Microsoft Edge** (recommended for live Speech-to-Text):
- Landing Page: `http://localhost:3000/`
- Sign In / Register: `http://localhost:3000/auth.html`
- Patient Dashboard: `http://localhost:3000/patient-dashboard.html`
- Doctor Dashboard: `http://localhost:3000/doctor-dashboard.html`

### Run Automated Tests
```bash
npm test
```

---

## Demo Login Credentials (Fictional Data Only)

| Role | Name | Email | Password |
| --- | --- | --- | --- |
| **Patient** | Elena Vance (Demo) | `patient.demo@mediconnect.local` | `PatientDemo123!` |
| **Patient** | Marcus Hale (Demo) | `hardofhearing.demo@mediconnect.local` | `PatientDemo123!` |
| **Doctor** | Dr. Priya Nair (Demo) | `doctor.demo@mediconnect.local` | `DoctorDemo123!` |
| **Doctor** | Dr. David Brooks (Demo) | `primarycare.demo@mediconnect.local` | `DoctorDemo123!` |

*(You can also click the **Fill** buttons on the Sign In page.)*

---

## REST API Reference

### Health
- `GET /api/health` — Server status & prototype notice

### Authentication
- `POST /api/auth/register` — Register patient or doctor (`role`, `full_name`, `email`, `password`, plus role details)
- `POST /api/auth/login` — Authenticate and return JWT + user profile
- `POST /api/auth/logout` — Revoke current JWT server-side
- `GET /api/auth/me` — Get current authenticated user, profile, and preferences

### Patients
- `GET /api/patients/profile` *(patient)* — Get profile
- `PUT /api/patients/profile` *(patient)* — Update profile
- `GET /api/patients/preferences` *(authenticated)* — Get accessibility preferences
- `PUT /api/patients/preferences` *(authenticated)* — Update accessibility preferences
- `GET /api/patients/appointments` *(patient)* — List patient's appointments
- `GET /api/patients/instructions` *(patient)* — List visual medical instructions shared with patient

### Doctors
- `GET /api/doctors` *(authenticated)* — List available doctors
- `GET /api/doctors/profile` *(doctor)* — Get doctor profile
- `PUT /api/doctors/profile` *(doctor)* — Update doctor profile
- `GET /api/doctors/patients` *(doctor)* — List connected patients & their communication preferences
- `GET /api/doctors/patients/:patientId/preferences` *(doctor)* — Authorized patient preference lookup
- `GET /api/doctors/appointments` *(doctor)* — List doctor's appointments

### Appointments
- `GET /api/appointments` *(authenticated)* — List scoped appointments (`?status=...`)
- `POST /api/appointments` *(patient)* — Request appointment (future date/time + conflict check)
- `PATCH /api/appointments/:id/status` *(doctor/patient)* — Doctor: `confirmed`/`rejected`/`completed`/`cancelled`; Patient: `cancelled` only
- `DELETE /api/appointments/:id` *(patient)* — Cancel pending/confirmed appointment

### Messages
- `GET /api/messages/contacts` *(authenticated)* — Contacts with unread counts & latest preview
- `GET /api/messages/conversation/:partnerId` *(authenticated)* — Retrieve conversation history & mark incoming read
- `POST /api/messages` *(authenticated)* — Send message (`receiver_id`, `content`, `message_type`)

### Visual Medical Instructions
- `GET /api/instructions` *(authenticated)* — List patient's received or doctor's created instructions
- `GET /api/instructions/:id` *(authenticated)* — View a single instruction (owner only)
- `POST /api/instructions` *(doctor)* — Create & share visual instruction with connected patient
- `PUT /api/instructions/:id` *(doctor)* — Edit own shared instruction
- `POST /api/instructions/:id/acknowledge` *(patient)* — Mark instruction as reviewed

---

## Known Browser & Prototype Limitations

- **Web Speech API (Speech-to-Text):** Supported best in **Google Chrome** and **Microsoft Edge**. Firefox, Safari (partial), and some embedded WebViews do not fully support continuous browser `SpeechRecognition`. Users in unsupported browsers see a clear notice and can use the **Typed-Text Fallback**.
- **Microphone Permissions:** Browser speech recognition requires `localhost` or `https://` and explicit user permission to access the microphone.
- **Text-to-Speech Voices:** Available voices depend on the user's operating system and browser.
- **Sign Language Translation:** MediConnect does **not** claim automatic ASL recognition or sign-language translation.
- **Security & Compliance:** Uses bcrypt password hashing, JWT authentication with server-side revocation, parameterized SQLite queries, and role-based access control — suitable for a hackathon prototype, **not** independently audited for HIPAA compliance or production medical deployment.

---

## Step-by-Step Hackathon Judge Demo Flow

1. Open `http://localhost:3000/` to show the **preserved original MediConnect landing page**. Click a visual instruction pill or type in the demo phone response box to show real TTS & accessible modals.
2. Click **Get Started** -> sign in as **Patient Demo (`patient.demo@mediconnect.local`)**.
3. Open **Accessibility**, toggle **Large Text** or **High-Contrast Mode**, and click **Save Accessibility Preferences**.
4. Open a second browser window (or Incognito) and sign in as **Doctor Demo (`doctor.demo@mediconnect.local`)**.
5. In the Patient window, go to **Appointments**, select a doctor, pick a future date/time, and submit a request. Watch it appear in the Doctor's **Pending Requests** and click **Accept**.
6. In the Patient window, open **Speech & Captions**, click **Start Microphone**, speak a sentence, and show live interim + final captions appearing in real time.
7. Type a patient response into **Patient Voice Output (Text-to-Speech)** and click **Speak Aloud**, then click **Send to Doctor Chat**.
8. Reply from the Doctor window (either typing or using **Dictate Caption (Mic)**). Verify real-time delivery via Socket.IO in the Patient window.
9. In the Doctor window, open **Visual Instructions**, create a step-by-step care guide, and click **Share with Patient**. Verify it displays cleanly in the Patient window and click **Mark as Reviewed**.
10. Refresh both browser tabs (and even restart the server) to verify accounts, preferences, appointments, messages, and instructions all persist in SQLite.
