(async function () {
  const API = window.MediConnectAPI;
  const Speech = window.MediConnectSpeech;
  const { escapeHtml, formatTimestamp, showToast, COMM_PROFILE_LABELS } = API;

  let currentUser = await API.requireAuthPage('patient');
  if (!currentUser) return;

  let doctors = [];
  let contacts = [];
  let appointments = [];
  let instructions = [];
  let activePartnerId = null;
  let activeMessages = [];
  let finalTranscript = '';
  let socket = null;
  let pollTimer = null;

  // Navigation switching
  const sidebarBtns = document.querySelectorAll('.sidebar-btn[data-panel]');
  const panels = document.querySelectorAll('.panel');

  function activatePanel(name) {
    sidebarBtns.forEach((btn) => {
      const match = btn.dataset.panel === name;
      btn.classList.toggle('active', match);
      btn.setAttribute('aria-selected', String(match));
    });
    panels.forEach((panel) => {
      panel.classList.toggle('active', panel.id === `panel-${name}`);
    });
  }

  sidebarBtns.forEach((btn) => {
    btn.addEventListener('click', () => activatePanel(btn.dataset.panel));
  });
  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => activatePanel(btn.dataset.goto));
  });

  document.getElementById('logout-btn').addEventListener('click', () => API.logout());

  // Set default date minimum on appointment request form to today
  const apptDateInput = document.getElementById('appt-date');
  const today = new Date();
  apptDateInput.min = today.toISOString().slice(0, 10);
  const tomorrow = new Date(today.getTime() + 86400000);
  apptDateInput.value = tomorrow.toISOString().slice(0, 10);
  document.getElementById('appt-time').value = '10:30';

  // Populate greeting, profile, and accessibility forms
  function renderUserInfo() {
    document.getElementById('overview-heading').textContent = `Welcome, ${currentUser.full_name}`;
    const prefs = currentUser.preferences || {};
    document.getElementById('stat-profile-mode').textContent =
      COMM_PROFILE_LABELS[prefs.communication_profile] || 'Live Captions';

    // Profile form
    const p = currentUser.profile || {};
    document.getElementById('prof-name').value = currentUser.full_name || '';
    document.getElementById('prof-email').value = currentUser.email || '';
    document.getElementById('prof-dob').value = p.date_of_birth || '';
    document.getElementById('prof-phone').value = p.phone || '';
    document.getElementById('prof-hearing').value = p.hearing_profile || 'Deaf';
    document.getElementById('prof-lang').value = p.preferred_language || 'English';
    document.getElementById('prof-emergency').value = p.emergency_contact || '';
    document.getElementById('prof-notes').value = p.notes || '';

    // Accessibility form
    document.getElementById('pref-comm-profile').value = prefs.communication_profile || 'live_captions';
    document.getElementById('pref-caption-size').value = prefs.captions_font_size || 'normal';
    document.getElementById('pref-live-captions').checked = Boolean(prefs.live_captions);
    document.getElementById('pref-text-comm').checked = Boolean(prefs.text_communication);
    document.getElementById('pref-tts').checked = Boolean(prefs.text_to_speech);
    document.getElementById('pref-visual').checked = Boolean(prefs.visual_instructions);
    document.getElementById('pref-large-text').checked = Boolean(prefs.large_text);
    document.getElementById('pref-high-contrast').checked = Boolean(prefs.high_contrast);
    document.getElementById('pref-reduced-motion').checked = Boolean(prefs.reduced_motion);
    const rate = Number(prefs.speech_rate) || 1.0;
    document.getElementById('pref-speech-rate').value = rate;
    document.getElementById('pref-rate-label').textContent = `${rate.toFixed(1)}x`;

    // Sync speech workspace controls
    document.getElementById('caption-size-quick').value = prefs.captions_font_size || 'normal';
    document.getElementById('tts-rate').value = rate;
    document.getElementById('tts-rate-label').textContent = `${rate.toFixed(1)}x`;
    API.applyAccessibilityPreferences(prefs);
  }

  // Real-time Socket.IO connection with reliable polling fallback
  function setConnectionStatus(mode, text) {
    const dot = document.getElementById('socket-dot');
    const label = document.getElementById('socket-label');
    dot.className = `connection-dot ${mode}`;
    label.textContent = text;
  }

  function startPollingFallback() {
    if (pollTimer) return;
    setConnectionStatus('polling', 'Auto-refreshing');
    pollTimer = setInterval(async () => {
      try {
        await loadContacts();
        if (activePartnerId) await loadConversation(activePartnerId, true);
      } catch {
        // Ignore transient poll errors
      }
    }, 8000);
  }

  function initSocket() {
    if (typeof window.io !== 'function') {
      startPollingFallback();
      return;
    }
    const socketBase = API.getApiBaseUrl();
    socket = socketBase
      ? window.io(socketBase, {
          auth: { token: API.getToken() },
          reconnectionAttempts: 5,
        })
      : window.io({
          auth: { token: API.getToken() },
          reconnectionAttempts: 5,
        });

    socket.on('connect', () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      setConnectionStatus('live', 'Real-time connected');
    });

    socket.on('connect_error', () => {
      startPollingFallback();
    });

    socket.on('disconnect', () => {
      setConnectionStatus('polling', 'Reconnecting...');
    });

    socket.on('message:new', (msg) => {
      loadContacts();
      const involvesActive =
        activePartnerId &&
        ((msg.sender_id === activePartnerId && msg.receiver_id === currentUser.id) ||
          (msg.sender_id === currentUser.id && msg.receiver_id === activePartnerId));

      if (involvesActive) {
        if (!activeMessages.some((m) => m.id === msg.id)) {
          activeMessages.push(msg);
          renderMessages();
        }
      } else if (msg.sender_id !== currentUser.id) {
        showToast(`New message from ${msg.sender_name}`, 'info');
      }
    });

    socket.on('typing:status', ({ senderId, senderName, isTyping }) => {
      const typingEl = document.getElementById('chat-typing');
      if (senderId === activePartnerId) {
        typingEl.textContent = isTyping ? `${senderName} is typing...` : '';
      }
    });

    socket.on('caption:incoming', ({ senderName, text, isFinal }) => {
      if (!text) return;
      if (isFinal) {
        finalTranscript = `${finalTranscript} [${senderName}]: ${text}`.trim();
        renderCaptions('');
      } else {
        renderCaptions(`[${senderName}]: ${text}`);
      }
    });

    socket.on('appointment:updated', ({ appointment }) => {
      showToast(`Appointment update: status is now ${appointment.status}.`, 'info');
      loadAppointments();
    });

    socket.on('instruction:shared', (inst) => {
      showToast(`New visual instruction shared: ${inst.title}`, 'success');
      loadInstructions();
    });

    socket.on('instruction:updated', (inst) => {
      showToast(`Visual instruction updated: ${inst.title}`, 'info');
      loadInstructions();
    });
  }

  // Data loaders
  async function loadDoctors() {
    const data = await API.apiRequest('/api/doctors');
    doctors = data.doctors || [];
    const select = document.getElementById('appt-doctor');
    if (doctors.length === 0) {
      select.innerHTML = '<option value="">No doctors available</option>';
      return;
    }
    select.innerHTML = doctors
      .map(
        (d) =>
          `<option value="${d.id}">${escapeHtml(d.full_name)} — ${escapeHtml(d.specialization)}${d.is_accepting_patients ? '' : ' (Not accepting)'}</option>`
      )
      .join('');
  }

  async function loadAppointments() {
    const data = await API.apiRequest('/api/patients/appointments');
    appointments = data.appointments || [];

    const upcoming = appointments.filter((a) => ['pending', 'confirmed'].includes(a.status));
    const past = appointments.filter((a) => !['pending', 'confirmed'].includes(a.status));

    document.getElementById('stat-upcoming').textContent = String(upcoming.length);

    const overviewEl = document.getElementById('overview-appointments');
    if (upcoming.length === 0) {
      overviewEl.innerHTML = '<div class="empty-state">No upcoming appointments yet.</div>';
    } else {
      overviewEl.innerHTML = upcoming
        .slice(0, 3)
        .map(
          (a) => `
          <div class="appt-card">
            <div class="appt-main">
              <div class="appt-title">${escapeHtml(a.doctor_name)}</div>
              <div class="appt-meta">${escapeHtml(a.appointment_date)} at ${escapeHtml(a.appointment_time)} &bull; ${escapeHtml(a.specialization || '')}</div>
              <div class="appt-meta">Mode: ${escapeHtml(a.communication_mode)}</div>
            </div>
            <span class="status-badge status-${escapeHtml(a.status)}">${escapeHtml(a.status)}</span>
          </div>`
        )
        .join('');
    }

    function renderList(items, allowCancel) {
      if (items.length === 0) {
        return '<div class="empty-state">No appointments in this section.</div>';
      }
      return items
        .map(
          (a) => `
          <div class="appt-card">
            <div class="appt-main">
              <div class="appt-title">${escapeHtml(a.doctor_name)} <span style="font-weight:400;color:var(--text-secondary);">— ${escapeHtml(a.specialization || '')}</span></div>
              <div class="appt-meta">${escapeHtml(a.appointment_date)} at ${escapeHtml(a.appointment_time)} &bull; Mode: ${escapeHtml(a.communication_mode)}</div>
              <div class="appt-reason">${escapeHtml(a.reason)}</div>
              ${a.doctor_notes ? `<div class="appt-meta" style="color:var(--primary);margin-top:0.35rem;"><strong>Doctor note:</strong> ${escapeHtml(a.doctor_notes)}</div>` : ''}
            </div>
            <div class="appt-actions">
              <span class="status-badge status-${escapeHtml(a.status)}">${escapeHtml(a.status)}</span>
              ${allowCancel ? `<button type="button" class="btn btn-danger btn-sm" data-cancel-appt="${a.id}">Cancel</button>` : ''}
            </div>
          </div>`
        )
        .join('');
    }

    document.getElementById('upcoming-appointments-list').innerHTML = renderList(upcoming, true);
    document.getElementById('past-appointments-list').innerHTML = renderList(past, false);

    document.querySelectorAll('[data-cancel-appt]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.cancelAppt;
        btn.disabled = true;
        try {
          await API.apiRequest(`/api/appointments/${id}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'cancelled' }),
          });
          showToast('Appointment cancelled.', 'success');
          await loadAppointments();
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });
  }

  async function loadInstructions() {
    const data = await API.apiRequest('/api/patients/instructions');
    instructions = data.instructions || [];
    document.getElementById('stat-instructions').textContent = String(instructions.length);

    const overviewEl = document.getElementById('overview-instructions');
    if (instructions.length === 0) {
      overviewEl.innerHTML = '<div class="empty-state">No visual medical instructions shared yet.</div>';
    } else {
      overviewEl.innerHTML = instructions
        .slice(0, 3)
        .map(
          (inst) => `
          <div class="appt-card">
            <div class="appt-main">
              <div class="appt-title">${escapeHtml(inst.title)}</div>
              <div class="appt-meta">From ${escapeHtml(inst.doctor_name)} &bull; ${(inst.steps || []).length} visual steps</div>
            </div>
            <span class="status-badge ${inst.acknowledged_at ? 'status-confirmed' : 'status-pending'}">${inst.acknowledged_at ? 'Reviewed' : 'New'}</span>
          </div>`
        )
        .join('');
    }

    const container = document.getElementById('patient-instructions-list');
    if (instructions.length === 0) {
      container.innerHTML = '<div class="card"><div class="empty-state">Your doctors have not shared any visual medical instructions yet.</div></div>';
      return;
    }

    container.innerHTML = instructions
      .map((inst) => API.renderInstructionCard(inst, { isDoctor: false, onAckAttr: 'data-ack-inst' }))
      .join('');

    container.querySelectorAll('[data-ack-inst]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await API.apiRequest(`/api/instructions/${btn.dataset.ackInst}/acknowledge`, {
            method: 'POST',
          });
          showToast('Instruction marked as reviewed.', 'success');
          await loadInstructions();
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });
  }

  async function loadContacts() {
    const data = await API.apiRequest('/api/messages/contacts');
    contacts = data.contacts || [];
    const totalUnread = contacts.reduce((sum, c) => sum + (Number(c.unread_count) || 0), 0);
    document.getElementById('stat-unread').textContent = String(totalUnread);
    const badge = document.getElementById('unread-badge');
    badge.textContent = String(totalUnread);
    badge.hidden = totalUnread === 0;

    const listEl = document.getElementById('doctor-contacts');
    if (contacts.length === 0) {
      listEl.innerHTML = '<div class="empty-state">No doctors available.</div>';
      return;
    }

    listEl.innerHTML = contacts
      .map(
        (c) => `
        <button type="button" class="contact-item ${c.id === activePartnerId ? 'active' : ''}" data-contact-id="${c.id}">
          <div class="contact-top">
            <span class="contact-name">${escapeHtml(c.full_name)}</span>
            ${c.unread_count > 0 ? `<span class="badge-count" style="background:var(--primary);color:#fff;font-size:0.7rem;padding:0.08rem 0.45rem;border-radius:999px;">${c.unread_count}</span>` : ''}
          </div>
          <div class="contact-meta">${escapeHtml(c.specialization || 'Clinician')}</div>
          ${c.last_message ? `<div class="contact-preview">${escapeHtml(c.last_message)}</div>` : ''}
        </button>`
      )
      .join('');

    listEl.querySelectorAll('[data-contact-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activePartnerId = Number(btn.dataset.contactId);
        loadConversation(activePartnerId);
      });
    });

    if (!activePartnerId && contacts.length > 0) {
      activePartnerId = contacts[0].id;
      loadConversation(activePartnerId, true);
    }
  }

  async function loadConversation(partnerId, silent = false) {
    try {
      const data = await API.apiRequest(`/api/messages/conversation/${partnerId}`);
      activeMessages = data.messages || [];
      const contact = contacts.find((c) => c.id === partnerId);
      document.getElementById('chat-partner-name').textContent = data.partner.full_name;
      document.getElementById('chat-partner-meta').textContent = contact?.specialization
        ? `${contact.specialization}${contact.clinic_name ? ` • ${contact.clinic_name}` : ''}`
        : 'Direct doctor-patient conversation';

      document.getElementById('chat-input').disabled = false;
      document.getElementById('chat-speak-btn').disabled = false;
      document.getElementById('chat-send-btn').disabled = false;
      document.getElementById('chat-read-last-btn').disabled = activeMessages.length === 0;
      document.getElementById('chat-typing').textContent = '';

      renderMessages();
      if (!silent) {
        loadContacts();
      }
    } catch (err) {
      if (!silent) showToast(err.message, 'error');
    }
  }

  function renderMessages() {
    const container = document.getElementById('chat-messages');
    document.getElementById('chat-read-last-btn').disabled = activeMessages.length === 0;
    if (activeMessages.length === 0) {
      container.innerHTML = '<div class="empty-state">No messages yet. Send the first message below.</div>';
      return;
    }

    const typeLabels = {
      text: '',
      caption_transcript: 'Live Captions',
      tts_message: 'Text-to-Speech',
    };

    container.innerHTML = activeMessages
      .map((m) => {
        const mine = m.sender_id === currentUser.id;
        const typeLabel = typeLabels[m.message_type] || '';
        return `
          <div class="msg-bubble ${mine ? 'mine' : ''}">
            <div class="msg-meta">
              <strong>${escapeHtml(mine ? 'You' : m.sender_name)}</strong>
              <span>${escapeHtml(formatTimestamp(m.created_at))}</span>
              ${typeLabel ? `<span class="msg-type-pill">${escapeHtml(typeLabel)}</span>` : ''}
            </div>
            <div class="msg-body">${escapeHtml(m.content)}</div>
          </div>`;
      })
      .join('');
    container.scrollTop = container.scrollHeight;
  }

  async function sendMessage(content, messageType = 'text') {
    const errEl = document.getElementById('chat-error');
    errEl.hidden = true;
    if (!activePartnerId) {
      errEl.textContent = 'Please select a doctor first.';
      errEl.hidden = false;
      return false;
    }
    const clean = String(content || '').trim();
    if (!clean) {
      errEl.textContent = 'Please enter a message before sending.';
      errEl.hidden = false;
      return false;
    }

    try {
      const res = await API.apiRequest('/api/messages', {
        method: 'POST',
        body: JSON.stringify({
          receiver_id: activePartnerId,
          content: clean,
          message_type: messageType,
        }),
      });
      if (!activeMessages.some((m) => m.id === res.data.id)) {
        activeMessages.push(res.data);
        renderMessages();
      }
      loadContacts();
      return true;
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
      return false;
    }
  }

  // Chat events
  document.getElementById('chat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('chat-input');
    const sendBtn = document.getElementById('chat-send-btn');
    sendBtn.disabled = true;
    const ok = await sendMessage(input.value, 'text');
    sendBtn.disabled = false;
    if (ok) {
      input.value = '';
      if (socket) socket.emit('typing', { receiverId: activePartnerId, isTyping: false });
    }
  });

  let typingTimeout = null;
  document.getElementById('chat-input').addEventListener('input', () => {
    if (!socket || !activePartnerId) return;
    socket.emit('typing', { receiverId: activePartnerId, isTyping: true });
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
      socket.emit('typing', { receiverId: activePartnerId, isTyping: false });
    }, 1500);
  });

  document.getElementById('chat-speak-btn').addEventListener('click', () => {
    const text = document.getElementById('chat-input').value.trim();
    const prefs = currentUser.preferences || {};
    Speech.speakText(text, {
      voiceName: document.getElementById('tts-voice').value || prefs.preferred_voice || '',
      rate: Number(document.getElementById('tts-rate').value) || prefs.speech_rate || 1.0,
      onError: (msg) => showToast(msg, 'warning'),
    });
  });

  document.getElementById('chat-read-last-btn').addEventListener('click', () => {
    const lastIncoming = [...activeMessages].reverse().find((m) => m.sender_id !== currentUser.id);
    if (!lastIncoming) {
      showToast('No doctor reply to read aloud yet.', 'info');
      return;
    }
    Speech.speakText(lastIncoming.content, {
      voiceName: document.getElementById('tts-voice').value || '',
      rate: Number(document.getElementById('tts-rate').value) || 1.0,
      onError: (msg) => showToast(msg, 'warning'),
    });
  });

  document.getElementById('refresh-messages-btn').addEventListener('click', () => {
    loadContacts();
    if (activePartnerId) loadConversation(activePartnerId);
  });

  // Speech-to-Text setup
  const captionBox = document.getElementById('caption-box');
  const captionFinalEl = document.getElementById('caption-final');
  const captionInterimEl = document.getElementById('caption-interim');
  const captionPlaceholderEl = document.getElementById('caption-placeholder');
  const micDot = document.getElementById('mic-dot');
  const micStatusText = document.getElementById('mic-status-text');
  const sttErrorBox = document.getElementById('stt-error-box');
  const btnSttStart = document.getElementById('btn-stt-start');
  const btnSttStop = document.getElementById('btn-stt-stop');

  function renderCaptions(interimText = '') {
    captionFinalEl.textContent = finalTranscript;
    captionInterimEl.textContent = interimText ? ` ${interimText}` : '';
    captionPlaceholderEl.style.display = finalTranscript || interimText ? 'none' : 'inline';
    captionBox.scrollTop = captionBox.scrollHeight;
  }

  const recognizer = Speech.createRecognizer({
    lang: 'en-US',
    onStatus(state, text) {
      micStatusText.textContent = text;
      const isListening = state === 'listening' || state === 'starting';
      micDot.classList.toggle('listening', state === 'listening');
      captionBox.classList.toggle('listening', state === 'listening');
      btnSttStart.disabled = isListening;
      btnSttStop.disabled = !isListening;
    },
    onTranscript({ finalChunk, interim }) {
      if (finalChunk) {
        finalTranscript = finalTranscript ? `${finalTranscript} ${finalChunk}` : finalChunk;
      }
      renderCaptions(interim);
    },
    onError(_code, message) {
      sttErrorBox.style.display = 'flex';
      sttErrorBox.textContent = message;
    },
  });

  if (!recognizer.supported) {
    sttErrorBox.style.display = 'flex';
    sttErrorBox.textContent =
      'Live microphone Speech-to-Text is not supported in this browser. Use Google Chrome or Microsoft Edge for real-time captions, or enter text using the Typed-Text Fallback below.';
    btnSttStart.disabled = true;
    micStatusText.textContent = 'Web Speech API unavailable — use typed fallback';
  }

  btnSttStart.addEventListener('click', () => {
    sttErrorBox.style.display = 'none';
    const lang = document.getElementById('stt-lang').value;
    recognizer.start(lang);
  });

  btnSttStop.addEventListener('click', () => recognizer.stop());

  document.getElementById('btn-stt-clear').addEventListener('click', () => {
    finalTranscript = '';
    renderCaptions('');
    sttErrorBox.style.display = 'none';
  });

  document.getElementById('btn-add-typed-caption').addEventListener('click', () => {
    const input = document.getElementById('stt-typed-fallback');
    const text = input.value.trim();
    if (!text) return;
    finalTranscript = finalTranscript ? `${finalTranscript} ${text}` : text;
    renderCaptions('');
    input.value = '';
  });

  document.getElementById('stt-typed-fallback').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      document.getElementById('btn-add-typed-caption').click();
    }
  });

  document.getElementById('btn-stt-copy-to-chat').addEventListener('click', () => {
    if (!finalTranscript.trim()) {
      showToast('Transcript is empty.', 'warning');
      return;
    }
    document.getElementById('chat-input').value = finalTranscript.trim();
    activatePanel('messages');
    showToast('Transcript copied to Doctor Messages.', 'success');
  });

  document.getElementById('caption-size-quick').addEventListener('change', (e) => {
    captionBox.classList.remove('captions-size-normal', 'captions-size-large', 'captions-size-xlarge');
    captionBox.classList.add(`captions-size-${e.target.value}`);
  });

  // Text-to-Speech setup
  const ttsVoiceSelect = document.getElementById('tts-voice');
  const ttsRateSlider = document.getElementById('tts-rate');
  const ttsRateLabel = document.getElementById('tts-rate-label');
  const ttsStatusText = document.getElementById('tts-status-text');

  Speech.populateVoiceSelect(ttsVoiceSelect, currentUser.preferences?.preferred_voice || '');

  ttsRateSlider.addEventListener('input', () => {
    ttsRateLabel.textContent = `${Number(ttsRateSlider.value).toFixed(1)}x`;
  });

  document.getElementById('btn-tts-speak').addEventListener('click', () => {
    const text = document.getElementById('tts-input').value.trim();
    Speech.speakText(text, {
      voiceName: ttsVoiceSelect.value,
      rate: Number(ttsRateSlider.value),
      onStart: () => {
        ttsStatusText.textContent = 'Speaking aloud...';
      },
      onEnd: () => {
        ttsStatusText.textContent = 'Finished speaking';
      },
      onError: (msg) => {
        ttsStatusText.textContent = 'TTS unavailable';
        showToast(msg, 'warning');
      },
    });
  });

  document.getElementById('btn-tts-stop').addEventListener('click', () => {
    Speech.stopSpeaking();
    ttsStatusText.textContent = 'Stopped';
  });

  document.getElementById('btn-tts-send-chat').addEventListener('click', async () => {
    const text = document.getElementById('tts-input').value.trim();
    if (!text) {
      showToast('Please enter a message first.', 'warning');
      return;
    }
    const ok = await sendMessage(text, 'tts_message');
    if (ok) {
      showToast('Message sent to your doctor conversation.', 'success');
      activatePanel('messages');
    }
  });

  document.querySelectorAll('[data-quick-phrase]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('tts-input').value = btn.dataset.quickPhrase;
    });
  });

  // Appointment request form
  document.getElementById('appointment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msgBox = document.getElementById('appt-form-message');
    msgBox.style.display = 'none';
    const submitBtn = document.getElementById('appt-submit-btn');
    submitBtn.disabled = true;

    try {
      await API.apiRequest('/api/appointments', {
        method: 'POST',
        body: JSON.stringify({
          doctor_id: Number(document.getElementById('appt-doctor').value),
          appointment_date: document.getElementById('appt-date').value,
          appointment_time: document.getElementById('appt-time').value,
          communication_mode: document.getElementById('appt-mode').value,
          reason: document.getElementById('appt-reason').value.trim(),
        }),
      });
      msgBox.style.display = 'flex';
      msgBox.className = 'notice notice-success';
      msgBox.textContent = 'Appointment request submitted successfully.';
      document.getElementById('appt-reason').value = '';
      await loadAppointments();
    } catch (err) {
      msgBox.style.display = 'flex';
      msgBox.className = 'notice notice-error';
      msgBox.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById('refresh-appts-btn').addEventListener('click', loadAppointments);
  document.getElementById('refresh-inst-btn').addEventListener('click', loadInstructions);

  // Accessibility preferences form
  const prefRateSlider = document.getElementById('pref-speech-rate');
  prefRateSlider.addEventListener('input', () => {
    document.getElementById('pref-rate-label').textContent = `${Number(prefRateSlider.value).toFixed(1)}x`;
  });

  document.getElementById('a11y-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msgBox = document.getElementById('a11y-message');
    msgBox.style.display = 'none';
    const btn = document.getElementById('save-a11y-btn');
    btn.disabled = true;

    try {
      const data = await API.apiRequest('/api/patients/preferences', {
        method: 'PUT',
        body: JSON.stringify({
          communication_profile: document.getElementById('pref-comm-profile').value,
          captions_font_size: document.getElementById('pref-caption-size').value,
          live_captions: document.getElementById('pref-live-captions').checked,
          text_communication: document.getElementById('pref-text-comm').checked,
          text_to_speech: document.getElementById('pref-tts').checked,
          visual_instructions: document.getElementById('pref-visual').checked,
          large_text: document.getElementById('pref-large-text').checked,
          high_contrast: document.getElementById('pref-high-contrast').checked,
          reduced_motion: document.getElementById('pref-reduced-motion').checked,
          speech_rate: Number(prefRateSlider.value),
          preferred_voice: ttsVoiceSelect.value || '',
        }),
      });
      currentUser.preferences = data.preferences;
      API.setSession(API.getToken(), currentUser);
      renderUserInfo();
      msgBox.style.display = 'flex';
      msgBox.className = 'notice notice-success';
      msgBox.textContent = 'Accessibility preferences saved and applied.';
      showToast('Accessibility preferences saved.', 'success');
    } catch (err) {
      msgBox.style.display = 'flex';
      msgBox.className = 'notice notice-error';
      msgBox.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  // Profile form
  document.getElementById('profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msgBox = document.getElementById('profile-message');
    msgBox.style.display = 'none';
    const btn = document.getElementById('save-profile-btn');
    btn.disabled = true;

    try {
      const data = await API.apiRequest('/api/patients/profile', {
        method: 'PUT',
        body: JSON.stringify({
          full_name: document.getElementById('prof-name').value.trim(),
          date_of_birth: document.getElementById('prof-dob').value,
          phone: document.getElementById('prof-phone').value.trim(),
          hearing_profile: document.getElementById('prof-hearing').value,
          preferred_language: document.getElementById('prof-lang').value.trim(),
          emergency_contact: document.getElementById('prof-emergency').value.trim(),
          notes: document.getElementById('prof-notes').value.trim(),
        }),
      });
      currentUser = data.user;
      API.setSession(API.getToken(), currentUser);
      renderUserInfo();
      msgBox.style.display = 'flex';
      msgBox.className = 'notice notice-success';
      msgBox.textContent = 'Patient profile updated successfully.';
    } catch (err) {
      msgBox.style.display = 'flex';
      msgBox.className = 'notice notice-error';
      msgBox.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  // Initial load
  renderUserInfo();
  initSocket();
  await Promise.all([loadDoctors(), loadAppointments(), loadInstructions(), loadContacts()]);
})();
