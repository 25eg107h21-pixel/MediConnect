// Connects the preserved original MediConnect landing page to the real full-stack application
// WITHOUT changing its visual appearance, layout, colors, typography, logo, or sections.

(function () {
  const token = localStorage.getItem('mc_auth_token');
  let user = null;
  try {
    user = JSON.parse(localStorage.getItem('mc_auth_user') || 'null');
  } catch {
    user = null;
  }

  const dashboardHref =
    token && user?.role === 'doctor'
      ? 'doctor-dashboard.html'
      : token && user?.role === 'patient'
      ? 'patient-dashboard.html'
      : 'auth.html';

  // Wire existing primary CTAs to the real auth / dashboard pages without altering text or styling
  const navCta = document.querySelector('.nav-cta');
  if (navCta) {
    navCta.setAttribute('href', dashboardHref);
  }

  const heroPrimaryBtn = document.querySelector('.hero-buttons .btn-primary');
  if (heroPrimaryBtn) {
    heroPrimaryBtn.setAttribute('href', token ? dashboardHref : 'auth.html?tab=register');
  }

  const ctaPrimaryBtn = document.querySelector('#cta .btn-white');
  if (ctaPrimaryBtn) {
    ctaPrimaryBtn.setAttribute('href', token ? dashboardHref : 'auth.html?tab=register');
  }

  // Accessible inline modal for demo visual instructions (replaces native alert() popups cleanly)
  const modalStyle = document.createElement('style');
  modalStyle.textContent = `
    .mc-modal-backdrop {
      position: fixed; inset: 0; background: rgba(15, 23, 42, 0.55);
      display: flex; align-items: center; justify-content: center;
      padding: 1rem; z-index: 1500;
    }
    .mc-modal {
      background: var(--bg-card); color: var(--text-primary);
      border: 1px solid var(--border); border-radius: 16px;
      max-width: 480px; width: 100%; padding: 1.5rem;
      box-shadow: var(--shadow-lg);
    }
    .mc-modal h3 { font-size: 1.15rem; margin-bottom: 0.75rem; color: var(--primary); }
    .mc-modal ul { margin: 0.75rem 0 1rem 1.2rem; color: var(--text-secondary); font-size: 0.92rem; }
    .mc-modal li { margin-bottom: 0.35rem; }
    .mc-demo-status {
      font-size: 0.75rem; margin-top: 0.45rem; color: var(--primary); font-weight: 500;
    }
  `;
  document.head.appendChild(modalStyle);

  function showVisualModal(title, summary, steps, note) {
    const existing = document.querySelector('.mc-modal-backdrop');
    if (existing) existing.remove();

    const backdrop = document.createElement('div');
    backdrop.className = 'mc-modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', title);

    const modal = document.createElement('div');
    modal.className = 'mc-modal';

    const h3 = document.createElement('h3');
    h3.textContent = title;
    modal.appendChild(h3);

    const p = document.createElement('p');
    p.style.fontSize = '0.9rem';
    p.textContent = summary;
    modal.appendChild(p);

    const ul = document.createElement('ul');
    steps.forEach((step) => {
      const li = document.createElement('li');
      li.textContent = step;
      ul.appendChild(li);
    });
    modal.appendChild(ul);

    const noteEl = document.createElement('p');
    noteEl.style.fontSize = '0.78rem';
    noteEl.style.color = 'var(--text-muted)';
    noteEl.style.marginBottom = '1rem';
    noteEl.textContent = note;
    modal.appendChild(noteEl);

    const actions = document.createElement('div');
    actions.style.display = 'flex';
    actions.style.gap = '0.6rem';
    actions.style.justifyContent = 'flex-end';
    actions.style.flexWrap = 'wrap';

    const openApp = document.createElement('a');
    openApp.href = dashboardHref;
    openApp.className = 'btn btn-primary';
    openApp.style.padding = '0.55rem 1rem';
    openApp.style.fontSize = '0.875rem';
    openApp.textContent = 'Open Full App';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn btn-secondary';
    closeBtn.style.padding = '0.55rem 1rem';
    closeBtn.style.fontSize = '0.875rem';
    closeBtn.textContent = 'Close';

    const close = () => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    closeBtn.addEventListener('click', close);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });
    document.addEventListener('keydown', onKey);

    actions.appendChild(closeBtn);
    actions.appendChild(openApp);
    modal.appendChild(actions);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    closeBtn.focus();
  }

  // Override native alert() handlers on demo visual buttons in capture phase
  const visualData = {
    medication: {
      title: 'Medication Schedule (Sample Demo)',
      summary: 'Structured step-by-step daily timing guide for clearer patient understanding.',
      steps: [
        'Morning: Take prescribed morning dose with breakfast and water',
        'Evening: Take prescribed evening dose with dinner',
        'Track any dizziness, fatigue, or missed doses for your next check-in',
      ],
      note: 'Sample demonstration only — not clinical advice or a real prescription.',
    },
    procedure: {
      title: 'Echocardiogram Procedure Guide (Sample Demo)',
      summary: 'Plain-language visual walkthrough of what typically happens during the scan.',
      steps: [
        'Check in 15 minutes early and confirm caption preferences',
        'Wear comfortable two-piece clothing or change into a clinic gown',
        'Gel is placed on the chest while a probe captures images (~20 min)',
        'Receive next steps in writing inside your MediConnect dashboard',
      ],
      note: 'Sample demonstration only — confirm preparation rules with your clinic.',
    },
    followup: {
      title: 'Follow-up Care Plan (Sample Demo)',
      summary: 'Accessible timeline keeping follow-up tasks and messages easy to review.',
      steps: [
        '2 weeks: Scheduled cardiology check-up',
        '4 weeks: Review lab results in plain language',
        'Anytime: Send non-urgent questions via MediConnect Messages',
      ],
      note: 'Sample demonstration only — not intended for emergency care.',
    },
  };

  document.querySelectorAll('[data-visual]').forEach((btn) => {
    btn.addEventListener(
      'click',
      (e) => {
        const key = btn.dataset.visual;
        const info = visualData[key];
        if (!info) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        showVisualModal(info.title, info.summary, info.steps, info.note);
      },
      true
    );
  });

  // Upgrade the demo patient response box to use real browser SpeechSynthesis TTS (no alert!)
  const patientInput = document.getElementById('patient-input');
  if (patientInput) {
    let statusEl = document.getElementById('mc-demo-tts-status');
    patientInput.addEventListener(
      'keypress',
      (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          e.stopImmediatePropagation();
          const text = patientInput.value.trim();
          if (!text) return;

          if (!statusEl) {
            statusEl = document.createElement('div');
            statusEl.id = 'mc-demo-tts-status';
            statusEl.className = 'mc-demo-status';
            statusEl.setAttribute('role', 'status');
            statusEl.setAttribute('aria-live', 'polite');
            patientInput.parentElement.appendChild(statusEl);
          }

          if ('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window) {
            window.speechSynthesis.cancel();
            const utter = new SpeechSynthesisUtterance(text);
            utter.onstart = () => {
              statusEl.textContent = `Speaking aloud: "${text}"`;
            };
            utter.onend = () => {
              statusEl.textContent = `Spoken via browser Text-to-Speech: "${text}"`;
            };
            utter.onerror = () => {
              statusEl.textContent = 'Browser could not play audio — message ready to send in the full dashboard.';
            };
            window.speechSynthesis.speak(utter);
            statusEl.textContent = `Playing via Text-to-Speech: "${text}"`;
          } else {
            statusEl.textContent = 'Text-to-Speech is not supported in this browser; your typed message can still be sent inside the dashboard.';
          }
          patientInput.value = '';
        }
      },
      true
    );
  }
})();
