// MediConnect shared API client, auth helpers, accessibility applier, and UI helpers

(function (global) {
  const TOKEN_KEY = 'mc_auth_token';
  const USER_KEY = 'mc_auth_user';

  function getToken() {
    return localStorage.getItem(TOKEN_KEY) || '';
  }

  function setSession(token, user) {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
  }

  function clearSession() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  }

  function getStoredUser() {
    try {
      const raw = localStorage.getItem(USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function getApiBaseUrl() {
    if (window.location.protocol === 'file:') {
      return 'http://localhost:3000';
    }
    const { protocol, hostname, port } = window.location;
    if (!port || port === '3000') {
      return '';
    }
    return `${protocol}//${hostname}:3000`;
  }

  async function apiRequest(url, options = {}) {
    const token = getToken();
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const baseUrl = getApiBaseUrl();
    const targetUrl = /^https?:\/\//i.test(url) ? url : `${baseUrl}${url}`;

    let response;
    try {
      response = await fetch(targetUrl, {
        ...options,
        headers,
        credentials: baseUrl ? 'include' : 'same-origin',
      });
    } catch (networkErr) {
      const serverOrigin = baseUrl || window.location.origin;
      const err = new Error(
        `Unable to reach the MediConnect server at ${serverOrigin}. Make sure the backend server is running.`
      );
      err.cause = networkErr;
      throw err;
    }

    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }

    if (!response.ok) {
      const err = new Error(data.error || `Request failed (${response.status})`);
      err.status = response.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  async function requireAuthPage(expectedRole) {
    const token = getToken();
    if (!token) {
      window.location.href = `auth.html?next=${encodeURIComponent(window.location.pathname)}`;
      return null;
    }
    try {
      const { user } = await apiRequest('/api/auth/me');
      setSession(token, user);
      if (expectedRole && user.role !== expectedRole) {
        window.location.href = user.role === 'doctor' ? 'doctor-dashboard.html' : 'patient-dashboard.html';
        return null;
      }
      applyAccessibilityPreferences(user.preferences);
      return user;
    } catch {
      clearSession();
      window.location.href = 'auth.html?expired=1';
      return null;
    }
  }

  async function logout() {
    try {
      if (getToken()) {
        await apiRequest('/api/auth/logout', { method: 'POST' });
      }
    } catch {
      // Ignore network errors during logout cleanup
    } finally {
      clearSession();
      window.location.href = 'auth.html';
    }
  }

  function applyAccessibilityPreferences(prefs) {
    const root = document.documentElement;
    if (!prefs) return;
    root.classList.toggle('a11y-large-text', Boolean(prefs.large_text));
    root.classList.toggle('a11y-high-contrast', Boolean(prefs.high_contrast));
    root.classList.toggle('a11y-reduced-motion', Boolean(prefs.reduced_motion));

    document.querySelectorAll('.caption-box').forEach((box) => {
      box.classList.remove('captions-size-normal', 'captions-size-large', 'captions-size-xlarge');
      box.classList.add(`captions-size-${prefs.captions_font_size || 'normal'}`);
    });
  }

  function ensureToastContainer() {
    let el = document.querySelector('.toast-container');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast-container';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }
    return el;
  }

  function showToast(message, type = 'info', duration = 4200) {
    const container = ensureToastContainer();
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, duration);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTimestamp(isoOrSql) {
    if (!isoOrSql) return '';
    // SQLite datetime('now') returns UTC "YYYY-MM-DD HH:MM:SS"
    const normalized = String(isoOrSql).includes('T')
      ? isoOrSql
      : `${String(isoOrSql).replace(' ', 'T')}Z`;
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) return isoOrSql;
    return date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  const COMM_PROFILE_LABELS = {
    live_captions: 'Live Captions',
    text_only: 'Text-Based Messaging',
    tts_assisted: 'Text-to-Speech Assisted',
    visual_first: 'Visual Instructions First',
    tactile_high_contrast: 'High-Contrast / Tactile-Friendly',
  };

  const CATEGORY_LABELS = {
    medication: 'Medication Schedule',
    procedure: 'Procedure Preparation',
    followup: 'Follow-Up Care',
    post_consultation: 'Post-Consultation Guide',
    general: 'General Guidance',
  };

  const STEP_ICONS = {
    pill: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/></svg>',
    clock: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>',
    water: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>',
    food: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/></svg>',
    calendar: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
    check: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
    alert: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    heart: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>',
    stethoscope: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3"/><path d="M8 15v1a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6v-4"/><circle cx="20" cy="10" r="2"/></svg>',
    clipboard: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/></svg>',
    phone: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>',
    eye: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
    rest: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 4v16"/><path d="M2 8h18a2 2 0 0 1 2 2v10"/><path d="M2 17h20"/><path d="M6 8v9"/></svg>',
    info: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
  };

  function getStepIconSvg(name) {
    return STEP_ICONS[name] || STEP_ICONS.info;
  }

  function renderInstructionCard(inst, options = {}) {
    const { isDoctor = false, onEditAttr = '', onAckAttr = '' } = options;
    const categoryLabel = CATEGORY_LABELS[inst.category] || inst.category;
    const stepsHtml = (inst.steps || [])
      .map(
        (step, idx) => `
        <div class="visual-step">
          <div class="visual-step-top">
            <div class="visual-step-icon" aria-hidden="true">${getStepIconSvg(step.icon)}</div>
            <div>
              <div class="visual-step-num">Step ${idx + 1}</div>
              <div class="visual-step-title">${escapeHtml(step.title)}</div>
            </div>
          </div>
          <p class="visual-step-detail">${escapeHtml(step.detail)}</p>
          ${step.timing ? `<div class="visual-step-timing">Timing: ${escapeHtml(step.timing)}</div>` : ''}
        </div>`
      )
      .join('');

    const footerActions = [];
    if (isDoctor) {
      footerActions.push(`<button type="button" class="btn btn-secondary btn-sm" ${onEditAttr}="${inst.id}">Edit Instruction</button>`);
    } else if (!inst.acknowledged_at) {
      footerActions.push(`<button type="button" class="btn btn-success btn-sm" ${onAckAttr}="${inst.id}">Mark as Reviewed</button>`);
    } else {
      footerActions.push(`<span class="status-badge status-confirmed">Reviewed ${escapeHtml(formatTimestamp(inst.acknowledged_at))}</span>`);
    }

    return `
      <article class="instruction-card">
        <div class="instruction-header">
          <div>
            <div style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap;margin-bottom:0.4rem;">
              <span class="category-pill ${escapeHtml(inst.category)}">${escapeHtml(categoryLabel)}</span>
              ${inst.is_sample ? '<span class="pref-tag">Sample Demo Data</span>' : ''}
            </div>
            <h3 style="font-size:1.1rem;font-weight:700;">${escapeHtml(inst.title)}</h3>
            <p style="font-size:0.84rem;color:var(--text-secondary);margin-top:0.2rem;">
              ${isDoctor ? `Shared with ${escapeHtml(inst.patient_name)}` : `From ${escapeHtml(inst.doctor_name)}${inst.specialization ? ` &bull; ${escapeHtml(inst.specialization)}` : ''}`}
              &bull; ${escapeHtml(formatTimestamp(inst.created_at))}
              ${inst.follow_up_date ? ` &bull; Follow-up: ${escapeHtml(inst.follow_up_date)}` : ''}
            </p>
          </div>
          <div style="display:flex;gap:0.5rem;align-items:center;">${footerActions.join('')}</div>
        </div>
        <p style="font-size:0.94rem;color:var(--text-primary);">${escapeHtml(inst.summary)}</p>
        <div class="visual-steps">${stepsHtml}</div>
        ${inst.warnings ? `
          <div class="notice notice-warning" style="margin-bottom:0;">
            ${getStepIconSvg('alert')}
            <div><strong>Important Note:</strong> ${escapeHtml(inst.warnings)}</div>
          </div>` : ''}
      </article>
    `;
  }

  global.MediConnectAPI = {
    getApiBaseUrl,
    getToken,
    setSession,
    clearSession,
    getStoredUser,
    apiRequest,
    requireAuthPage,
    logout,
    applyAccessibilityPreferences,
    showToast,
    escapeHtml,
    formatTimestamp,
    COMM_PROFILE_LABELS,
    CATEGORY_LABELS,
    getStepIconSvg,
    renderInstructionCard,
  };
})(window);
