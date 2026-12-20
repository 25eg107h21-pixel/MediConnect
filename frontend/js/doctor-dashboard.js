(async function () {
  const API = window.MediConnectAPI;
  const Speech = window.MediConnectSpeech;
  const { escapeHtml, formatTimestamp, showToast, COMM_PROFILE_LABELS } = API;

  let currentUser = await API.requireAuthPage('doctor');
  if (!currentUser) return;

  let patients = [];
  let contacts = [];
  let appointments = [];
  let instructions = [];
  let activePartnerId = null;
  let activeMessages = [];
  let messageTypeOverride = 'text';
  let socket = null;
  let pollTimer = null;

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

  sidebarBtns.forEach((btn) => btn.addEventListener('click', () => activatePanel(btn.dataset.panel)));
  document.querySelectorAll('[data-goto]').forEach((btn) => btn.addEventListener('click', () => activatePanel(btn.dataset.goto)));
  document.getElementById('logout-btn').addEventListener('click', () => API.logout());

  function renderProfileForm() {
    document.getElementById('doc-overview-heading').textContent = `Welcome, ${currentUser.full_name}`;
    const p = currentUser.profile || {};
    document.getElementById('doc-overview-subtitle').textContent =
      `${p.specialization || 'Clinician'}${p.clinic_name ? ` • ${p.clinic_name}` : ''}`;

    document.getElementById('doc-name').value = currentUser.full_name || '';
    document.getElementById('doc-email').value = currentUser.email || '';
    document.getElementById('doc-spec').value = p.specialization || '';
    document.getElementById('doc-clinic').value = p.clinic_name || '';
    document.getElementById('doc-license').value = p.license_number || '';
    document.getElementById('doc-exp').value = p.experience_years ?? 0;
    document.getElementById('doc-hours').value = p.consultation_hours || '';
    document.getElementById('doc-bio').value = p.bio || '';
    document.getElementById('doc-accepting').checked = p.is_accepting_patients !== 0;
  }

  function renderPrefTags(prefs = {}) {
    const tags = [];
    if (prefs.communication_profile) {
      tags.push(COMM_PROFILE_LABELS[prefs.communication_profile] || prefs.communication_profile);
    }
    if (prefs.live_captions) tags.push('Live Captions');
    if (prefs.text_to_speech) tags.push('TTS Enabled');
    if (prefs.visual_instructions) tags.push('Visual Guides');
    if (prefs.high_contrast) tags.push('High Contrast');
    if (prefs.large_text) tags.push('Large Text');
    return tags
      .slice(0, 5)
      .map((t) => `<span class="pref-tag">${escapeHtml(t)}</span>`)
      .join('');
  }

  // Real-time Socket.IO connection with polling fallback
  function setConnectionStatus(mode, text) {
    document.getElementById('socket-dot').className = `connection-dot ${mode}`;
    document.getElementById('socket-label').textContent = text;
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
      ? window.io(socketBase, { auth: { token: API.getToken() }, reconnectionAttempts: 5 })
      : window.io({ auth: { token: API.getToken() }, reconnectionAttempts: 5 });

    socket.on('connect', () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      setConnectionStatus('live', 'Real-time connected');
    });
    socket.on('connect_error', startPollingFallback);
    socket.on('disconnect', () => setConnectionStatus('polling', 'Reconnecting...'));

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
      if (senderId === activePartnerId) {
        document.getElementById('chat-typing').textContent = isTyping ? `${senderName} is typing...` : '';
      }
    });

    socket.on('appointment:updated', () => {
      showToast('Appointment schedule updated.', 'info');
      loadAppointments();
      loadPatients();
      loadContacts();
    });
  }

  // Loaders
  async function loadPatients() {
    const data = await API.apiRequest('/api/doctors/patients');
    patients = data.patients || [];
    document.getElementById('stat-patients').textContent = String(patients.length);

    const overviewEl = document.getElementById('overview-patients');
    if (patients.length === 0) {
      overviewEl.innerHTML = '<div class="empty-state">No connected patients yet.</div>';
    } else {
      overviewEl.innerHTML = patients
        .slice(0, 3)
        .map(
          (p) => `
          <div class="appt-card">
            <div class="appt-main">
              <div class="appt-title">${escapeHtml(p.full_name)}</div>
              <div class="appt-meta">${escapeHtml(p.hearing_profile)} &bull; ${escapeHtml(p.preferred_language)}</div>
              <div style="display:flex;gap:0.35rem;flex-wrap:wrap;margin-top:0.4rem;">${renderPrefTags(p.preferences)}</div>
            </div>
          </div>`
        )
        .join('');
    }

    const dirEl = document.getElementById('patients-directory');
    if (patients.length === 0) {
      dirEl.innerHTML = '<div class="card"><div class="empty-state">Patients will appear here once they request an appointment or send you a message.</div></div>';
    } else {
      dirEl.innerHTML = patients
        .map(
          (p) => `
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:1rem;flex-wrap:wrap;">
              <div>
                <h2 style="font-size:1.05rem;font-weight:700;">${escapeHtml(p.full_name)}</h2>
                <p style="font-size:0.86rem;color:var(--text-secondary);">
                  ${escapeHtml(p.hearing_profile)} &bull; Preferred Language: ${escapeHtml(p.preferred_language)} &bull; ${escapeHtml(p.email)}
                </p>
                <div style="display:flex;gap:0.4rem;flex-wrap:wrap;margin-top:0.6rem;">
                  ${renderPrefTags(p.preferences)}
                  <span class="pref-tag">Caption Size: ${escapeHtml(p.preferences?.captions_font_size || 'normal')}</span>
                </div>
              </div>
              <div class="toolbar">
                <button type="button" class="btn btn-secondary btn-sm" data-msg-patient="${p.id}">Message</button>
                <button type="button" class="btn btn-primary btn-sm" data-inst-patient="${p.id}">Share Guide</button>
              </div>
            </div>
          </div>`
        )
        .join('');

      dirEl.querySelectorAll('[data-msg-patient]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activePartnerId = Number(btn.dataset.msgPatient);
          activatePanel('messages');
          loadConversation(activePartnerId);
        });
      });

      dirEl.querySelectorAll('[data-inst-patient]').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.getElementById('inst-patient').value = btn.dataset.instPatient;
          activatePanel('instructions');
        });
      });
    }

    // Populate patient select in instruction builder
    const instSelect = document.getElementById('inst-patient');
    const prevVal = instSelect.value;
    if (patients.length === 0) {
      instSelect.innerHTML = '<option value="">No connected patients</option>';
    } else {
      instSelect.innerHTML = patients
        .map((p) => `<option value="${p.id}">${escapeHtml(p.full_name)} (${escapeHtml(p.hearing_profile)})</option>`)
        .join('');
      if (prevVal && patients.some((p) => String(p.id) === prevVal)) {
        instSelect.value = prevVal;
      }
    }
  }

  async function loadAppointments() {
    const data = await API.apiRequest('/api/doctors/appointments');
    appointments = data.appointments || [];

    const pending = appointments.filter((a) => a.status === 'pending');
    const confirmed = appointments.filter((a) => a.status === 'confirmed');
    const past = appointments.filter((a) => !['pending', 'confirmed'].includes(a.status));

    document.getElementById('stat-pending').textContent = String(pending.length);
    document.getElementById('stat-confirmed').textContent = String(confirmed.length);
    const badge = document.getElementById('pending-badge');
    badge.textContent = String(pending.length);
    badge.hidden = pending.length === 0;

    function buildCard(a, actionsHtml) {
      const prefChips = [];
      if (a.communication_mode) prefChips.push(a.communication_mode);
      if (a.high_contrast) prefChips.push('High Contrast');
      if (a.large_text) prefChips.push('Large Text');
      if (a.visual_instructions) prefChips.push('Visual Guides');

      return `
        <div class="appt-card">
          <div class="appt-main">
            <div class="appt-title">${escapeHtml(a.patient_name)} <span style="font-weight:400;color:var(--text-secondary);">(${escapeHtml(a.hearing_profile || 'Patient')})</span></div>
            <div class="appt-meta">${escapeHtml(a.appointment_date)} at ${escapeHtml(a.appointment_time)}</div>
            <div class="appt-reason">${escapeHtml(a.reason)}</div>
            <div style="display:flex;gap:0.35rem;flex-wrap:wrap;margin-top:0.45rem;">
              ${prefChips.map((c) => `<span class="pref-tag">${escapeHtml(c)}</span>`).join('')}
            </div>
            ${a.doctor_notes ? `<div class="appt-meta" style="color:var(--primary);margin-top:0.35rem;"><strong>Note:</strong> ${escapeHtml(a.doctor_notes)}</div>` : ''}
          </div>
          <div class="appt-actions" style="flex-direction:column;align-items:flex-end;">
            <span class="status-badge status-${escapeHtml(a.status)}">${escapeHtml(a.status)}</span>
            <div class="toolbar" style="justify-content:flex-end;">${actionsHtml}</div>
          </div>
        </div>`;
    }

    const overviewEl = document.getElementById('overview-requests');
    overviewEl.innerHTML = pending.length === 0
      ? '<div class="empty-state">No pending appointment requests.</div>'
      : pending
          .slice(0, 3)
          .map((a) =>
            buildCard(
              a,
              `<button type="button" class="btn btn-success btn-sm" data-status-id="${a.id}" data-new-status="confirmed">Accept</button>
               <button type="button" class="btn btn-danger btn-sm" data-status-id="${a.id}" data-new-status="rejected">Decline</button>`
            )
          )
          .join('');

    document.getElementById('doc-pending-list').innerHTML = pending.length === 0
      ? '<div class="empty-state">No pending requests right now.</div>'
      : pending
          .map((a) =>
            buildCard(
              a,
              `<button type="button" class="btn btn-success btn-sm" data-status-id="${a.id}" data-new-status="confirmed">Accept</button>
               <button type="button" class="btn btn-danger btn-sm" data-status-id="${a.id}" data-new-status="rejected">Reject</button>`
            )
          )
          .join('');

    document.getElementById('doc-confirmed-list').innerHTML = confirmed.length === 0
      ? '<div class="empty-state">No confirmed upcoming appointments.</div>'
      : confirmed
          .map((a) =>
            buildCard(
              a,
              `<button type="button" class="btn btn-primary btn-sm" data-status-id="${a.id}" data-new-status="completed">Mark Completed</button>
               <button type="button" class="btn btn-danger btn-sm" data-status-id="${a.id}" data-new-status="cancelled">Cancel</button>`
            )
          )
          .join('');

    document.getElementById('doc-past-list').innerHTML = past.length === 0
      ? '<div class="empty-state">No past appointments recorded.</div>'
      : past.map((a) => buildCard(a, '')).join('');

    document.querySelectorAll('[data-status-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.statusId;
        const status = btn.dataset.newStatus;
        btn.disabled = true;
        try {
          await API.apiRequest(`/api/appointments/${id}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status }),
          });
          showToast(`Appointment updated to ${status}.`, 'success');
          await loadAppointments();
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

    const listEl = document.getElementById('patient-contacts');
    if (contacts.length === 0) {
      listEl.innerHTML = '<div class="empty-state">No connected patients yet.</div>';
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
          <div class="contact-meta">${escapeHtml(c.hearing_profile || 'Patient')}</div>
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
      document.getElementById('chat-partner-name').textContent = data.partner.full_name;
      const pInfo = patients.find((p) => p.id === partnerId);
      document.getElementById('chat-partner-meta').textContent = pInfo
        ? `${pInfo.hearing_profile} • ${pInfo.preferred_language}`
        : 'Connected Patient';
      document.getElementById('chat-partner-prefs').innerHTML = pInfo
        ? renderPrefTags(pInfo.preferences)
        : '';

      document.getElementById('chat-input').disabled = false;
      document.getElementById('chat-speak-btn').disabled = false;
      document.getElementById('chat-send-btn').disabled = false;
      document.getElementById('doc-stt-btn').disabled = !docRecognizer.supported;
      document.getElementById('chat-typing').textContent = '';

      renderMessages();
      if (!silent) loadContacts();
    } catch (err) {
      if (!silent) showToast(err.message, 'error');
    }
  }

  function renderMessages() {
    const container = document.getElementById('chat-messages');
    if (activeMessages.length === 0) {
      container.innerHTML = '<div class="empty-state">No messages yet. Start the conversation below.</div>';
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

  // Doctor Speech-to-Text dictation inside messaging (relays live captions to patient!)
  const docSttBtn = document.getElementById('doc-stt-btn');
  const docSttStopBtn = document.getElementById('doc-stt-stop-btn');
  const docSttStatus = document.getElementById('doc-stt-status');
  const docModeHint = document.getElementById('doc-msg-mode-hint');
  const chatInput = document.getElementById('chat-input');

  const docRecognizer = Speech.createRecognizer({
    lang: 'en-US',
    onStatus(state, text) {
      docSttStatus.textContent = text;
      const listening = state === 'listening' || state === 'starting';
      docSttStopBtn.hidden = !listening;
      docSttBtn.hidden = listening;
    },
    onTranscript({ finalChunk, interim }) {
      if (finalChunk) {
        chatInput.value = `${chatInput.value} ${finalChunk}`.trim();
        messageTypeOverride = 'caption_transcript';
        docModeHint.textContent = 'Mode: Live Caption Transcript';
        if (socket && activePartnerId) {
          socket.emit('caption:live', { receiverId: activePartnerId, text: finalChunk, isFinal: true });
        }
      } else if (interim && socket && activePartnerId) {
        socket.emit('caption:live', { receiverId: activePartnerId, text: interim, isFinal: false });
      }
    },
    onError(_code, msg) {
      showToast(msg, 'warning');
    },
  });

  if (!docRecognizer.supported) {
    docSttStatus.textContent = 'Mic captions unavailable in this browser';
  }

  docSttBtn.addEventListener('click', () => docRecognizer.start('en-US'));
  docSttStopBtn.addEventListener('click', () => docRecognizer.stop());

  document.getElementById('chat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('chat-error');
    errEl.hidden = true;
    const text = chatInput.value.trim();
    if (!activePartnerId || !text) {
      errEl.textContent = !activePartnerId ? 'Select a patient first.' : 'Enter a message before sending.';
      errEl.hidden = false;
      return;
    }

    const sendBtn = document.getElementById('chat-send-btn');
    sendBtn.disabled = true;
    try {
      const res = await API.apiRequest('/api/messages', {
        method: 'POST',
        body: JSON.stringify({
          receiver_id: activePartnerId,
          content: text,
          message_type: messageTypeOverride,
        }),
      });
      if (!activeMessages.some((m) => m.id === res.data.id)) {
        activeMessages.push(res.data);
        renderMessages();
      }
      chatInput.value = '';
      messageTypeOverride = 'text';
      docModeHint.textContent = 'Mode: Written Reply';
      if (socket) socket.emit('typing', { receiverId: activePartnerId, isTyping: false });
      loadContacts();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    } finally {
      sendBtn.disabled = false;
    }
  });

  document.getElementById('chat-speak-btn').addEventListener('click', () => {
    Speech.speakText(chatInput.value.trim(), {
      onError: (msg) => showToast(msg, 'warning'),
    });
  });

  document.getElementById('refresh-messages-btn').addEventListener('click', () => {
    loadContacts();
    if (activePartnerId) loadConversation(activePartnerId);
  });
  document.getElementById('refresh-appts-btn').addEventListener('click', loadAppointments);

  // Visual Medical Instructions builder
  const stepsBuilder = document.getElementById('steps-builder');
  const ICON_OPTIONS = [
    ['pill', 'Medication'],
    ['clock', 'Timing'],
    ['water', 'Hydration'],
    ['food', 'With Food'],
    ['calendar', 'Schedule'],
    ['check', 'Checklist'],
    ['heart', 'Heart / Vitals'],
    ['stethoscope', 'Exam / Check'],
    ['clipboard', 'Notes'],
    ['phone', 'Contact'],
    ['eye', 'Visual / Read'],
    ['rest', 'Rest'],
    ['alert', 'Caution'],
    ['info', 'Info'],
  ];

  function addStepRow(step = { icon: 'check', title: '', detail: '', timing: '' }) {
    const row = document.createElement('div');
    row.className = 'step-builder-row';
    const optionsHtml = ICON_OPTIONS.map(
      ([val, label]) => `<option value="${val}" ${step.icon === val ? 'selected' : ''}>${label}</option>`
    ).join('');

    row.innerHTML = `
      <select class="form-select step-icon" aria-label="Step icon">${optionsHtml}</select>
      <input type="text" class="form-input step-title" placeholder="Step title *" value="${escapeHtml(step.title)}" required>
      <input type="text" class="form-input step-detail" placeholder="Plain-language explanation *" value="${escapeHtml(step.detail)}" required>
      <input type="text" class="form-input step-timing" placeholder="Timing (e.g., Morning)" value="${escapeHtml(step.timing || '')}">
      <button type="button" class="btn btn-danger btn-sm remove-step-btn" aria-label="Remove step">Remove</button>
    `;
    row.querySelector('.remove-step-btn').addEventListener('click', () => {
      if (stepsBuilder.children.length <= 1) {
        showToast('At least one step is required.', 'warning');
        return;
      }
      row.remove();
    });
    stepsBuilder.appendChild(row);
  }

  function resetInstructionForm() {
    document.getElementById('inst-id').value = '';
    document.getElementById('inst-title').value = '';
    document.getElementById('inst-category').value = 'followup';
    document.getElementById('inst-summary').value = '';
    document.getElementById('inst-warnings').value = '';
    document.getElementById('inst-followup-date').value = '';
    document.getElementById('inst-patient').disabled = false;
    document.getElementById('inst-form-title').textContent = 'Create & Share Visual Instruction';
    document.getElementById('inst-submit-btn').textContent = 'Share with Patient';
    document.getElementById('inst-editing-badge').hidden = true;
    document.getElementById('inst-cancel-edit-btn').hidden = true;
    stepsBuilder.innerHTML = '';
    addStepRow({ icon: 'clipboard', title: '', detail: '', timing: '' });
  }

  document.getElementById('add-step-btn').addEventListener('click', () => addStepRow());
  document.getElementById('reset-inst-form-btn').addEventListener('click', resetInstructionForm);
  document.getElementById('inst-cancel-edit-btn').addEventListener('click', resetInstructionForm);

  async function loadInstructions() {
    const data = await API.apiRequest('/api/instructions');
    instructions = data.instructions || [];
    const container = document.getElementById('doc-instructions-list');
    if (instructions.length === 0) {
      container.innerHTML = '<div class="empty-state">You have not shared any visual medical instructions yet.</div>';
      return;
    }

    container.innerHTML = instructions
      .map((inst) => API.renderInstructionCard(inst, { isDoctor: true, onEditAttr: 'data-edit-inst' }))
      .join('');

    container.querySelectorAll('[data-edit-inst]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inst = instructions.find((i) => String(i.id) === btn.dataset.editInst);
        if (!inst) return;
        document.getElementById('inst-id').value = inst.id;
        document.getElementById('inst-patient').value = inst.patient_id;
        document.getElementById('inst-patient').disabled = true;
        document.getElementById('inst-category').value = inst.category;
        document.getElementById('inst-title').value = inst.title;
        document.getElementById('inst-followup-date').value = inst.follow_up_date || '';
        document.getElementById('inst-summary').value = inst.summary;
        document.getElementById('inst-warnings').value = inst.warnings || '';
        document.getElementById('inst-form-title').textContent = `Editing: ${inst.title}`;
        document.getElementById('inst-submit-btn').textContent = 'Save Changes';
        document.getElementById('inst-editing-badge').hidden = false;
        document.getElementById('inst-cancel-edit-btn').hidden = false;
        stepsBuilder.innerHTML = '';
        (inst.steps || []).forEach((s) => addStepRow(s));
        document.getElementById('instruction-form').scrollIntoView({ behavior: 'smooth' });
      });
    });
  }

  document.getElementById('refresh-inst-btn').addEventListener('click', loadInstructions);

  document.getElementById('instruction-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msgBox = document.getElementById('inst-form-message');
    msgBox.style.display = 'none';

    const steps = [...stepsBuilder.querySelectorAll('.step-builder-row')].map((row) => ({
      icon: row.querySelector('.step-icon').value,
      title: row.querySelector('.step-title').value.trim(),
      detail: row.querySelector('.step-detail').value.trim(),
      timing: row.querySelector('.step-timing').value.trim(),
    }));

    const payload = {
      patient_id: Number(document.getElementById('inst-patient').value),
      category: document.getElementById('inst-category').value,
      title: document.getElementById('inst-title').value.trim(),
      summary: document.getElementById('inst-summary').value.trim(),
      warnings: document.getElementById('inst-warnings').value.trim(),
      follow_up_date: document.getElementById('inst-followup-date').value,
      steps,
    };

    const editingId = document.getElementById('inst-id').value;
    const btn = document.getElementById('inst-submit-btn');
    btn.disabled = true;

    try {
      if (editingId) {
        await API.apiRequest(`/api/instructions/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showToast('Visual instruction updated.', 'success');
      } else {
        await API.apiRequest('/api/instructions', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('Visual medical instruction shared with patient.', 'success');
      }
      resetInstructionForm();
      await loadInstructions();
      msgBox.style.display = 'flex';
      msgBox.className = 'notice notice-success';
      msgBox.textContent = editingId
        ? 'Instruction updated successfully.'
        : 'Visual medical instruction shared with patient.';
    } catch (err) {
      msgBox.style.display = 'flex';
      msgBox.className = 'notice notice-error';
      msgBox.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  // Doctor profile save
  document.getElementById('doc-profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msgBox = document.getElementById('doc-profile-message');
    msgBox.style.display = 'none';
    const btn = document.getElementById('save-doc-profile-btn');
    btn.disabled = true;

    try {
      const data = await API.apiRequest('/api/doctors/profile', {
        method: 'PUT',
        body: JSON.stringify({
          full_name: document.getElementById('doc-name').value.trim(),
          specialization: document.getElementById('doc-spec').value.trim(),
          clinic_name: document.getElementById('doc-clinic').value.trim(),
          license_number: document.getElementById('doc-license').value.trim(),
          experience_years: Number(document.getElementById('doc-exp').value) || 0,
          consultation_hours: document.getElementById('doc-hours').value.trim(),
          bio: document.getElementById('doc-bio').value.trim(),
          is_accepting_patients: document.getElementById('doc-accepting').checked,
        }),
      });
      currentUser = data.user;
      API.setSession(API.getToken(), currentUser);
      renderProfileForm();
      msgBox.style.display = 'flex';
      msgBox.className = 'notice notice-success';
      msgBox.textContent = 'Doctor profile saved successfully.';
    } catch (err) {
      msgBox.style.display = 'flex';
      msgBox.className = 'notice notice-error';
      msgBox.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  // Initial load
  renderProfileForm();
  resetInstructionForm();
  initSocket();
  await Promise.all([loadPatients(), loadAppointments(), loadInstructions(), loadContacts()]);
})();
