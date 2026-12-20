(function () {
  const { apiRequest, setSession, getToken, getStoredUser } = window.MediConnectAPI;

  const params = new URLSearchParams(window.location.search);
  const tabLogin = document.getElementById('tab-login');
  const tabRegister = document.getElementById('tab-register');
  const panelLogin = document.getElementById('panel-login');
  const panelRegister = document.getElementById('panel-register');
  const messageBox = document.getElementById('auth-message');

  // If already logged in with a valid token, redirect directly to dashboard
  const existingToken = getToken();
  const existingUser = getStoredUser();
  if (existingToken && existingUser?.role && !params.get('expired')) {
    apiRequest('/api/auth/me')
      .then(({ user }) => {
        window.location.href = user.role === 'doctor' ? 'doctor-dashboard.html' : 'patient-dashboard.html';
      })
      .catch(() => {});
  }

  function showMessage(text, type = 'error') {
    messageBox.style.display = 'flex';
    messageBox.className = `notice notice-${type}`;
    messageBox.textContent = text;
  }

  function clearMessage() {
    messageBox.style.display = 'none';
    messageBox.textContent = '';
  }

  function switchTab(mode) {
    clearMessage();
    const isRegister = mode === 'register';
    tabLogin.setAttribute('aria-selected', String(!isRegister));
    tabRegister.setAttribute('aria-selected', String(isRegister));
    panelLogin.hidden = isRegister;
    panelRegister.hidden = !isRegister;
  }

  tabLogin.addEventListener('click', () => switchTab('login'));
  tabRegister.addEventListener('click', () => switchTab('register'));

  if (params.get('tab') === 'register') {
    switchTab('register');
  }
  if (params.get('expired') === '1') {
    showMessage('Your previous session has expired. Please sign in again.', 'warning');
  }

  // Role toggle inside registration form
  const roleButtons = document.querySelectorAll('.role-option');
  const roleInput = document.getElementById('register-role');
  const patientFields = document.getElementById('patient-fields');
  const doctorFields = document.getElementById('doctor-fields');

  roleButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const role = btn.dataset.role;
      roleInput.value = role;
      roleButtons.forEach((b) => {
        const active = b.dataset.role === role;
        b.classList.toggle('selected', active);
        b.setAttribute('aria-pressed', String(active));
      });
      patientFields.hidden = role !== 'patient';
      doctorFields.hidden = role !== 'doctor';
    });
  });

  // Demo credential quick-fill buttons
  document.getElementById('fill-patient-demo').addEventListener('click', () => {
    switchTab('login');
    document.getElementById('login-email').value = 'patient.demo@mediconnect.local';
    document.getElementById('login-password').value = 'PatientDemo123!';
    showMessage('Demo patient credentials filled. Click "Sign In to MediConnect" to continue.', 'info');
  });

  document.getElementById('fill-doctor-demo').addEventListener('click', () => {
    switchTab('login');
    document.getElementById('login-email').value = 'doctor.demo@mediconnect.local';
    document.getElementById('login-password').value = 'DoctorDemo123!';
    showMessage('Demo doctor credentials filled. Click "Sign In to MediConnect" to continue.', 'info');
  });

  // Login submit
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMessage();

    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;
    const submitBtn = document.getElementById('login-submit');

    if (!email || !password) {
      showMessage('Please enter both your email address and password.');
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Signing in...';
    try {
      const data = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setSession(data.token, data.user);
      window.location.href =
        data.user.role === 'doctor' ? 'doctor-dashboard.html' : 'patient-dashboard.html';
    } catch (err) {
      showMessage(err.message || 'Unable to sign in. Please check your credentials.');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Sign In to MediConnect';
    }
  });

  // Register submit
  document.getElementById('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMessage();

    const role = roleInput.value;
    const full_name = document.getElementById('reg-name').value.trim();
    const email = document.getElementById('reg-email').value.trim();
    const password = document.getElementById('reg-password').value;

    if (full_name.length < 2) {
      showMessage('Please enter your full name.');
      return;
    }
    if (!email) {
      showMessage('Please enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      showMessage('Password must be at least 8 characters long.');
      return;
    }

    const payload = { role, full_name, email, password };
    if (role === 'patient') {
      payload.hearing_profile = document.getElementById('reg-hearing-profile').value;
      payload.communication_profile = document.getElementById('reg-comm-pref').value;
      payload.phone = document.getElementById('reg-phone').value.trim();
      payload.date_of_birth = document.getElementById('reg-dob').value;
    } else {
      const specialization = document.getElementById('reg-specialization').value.trim();
      if (specialization.length < 2) {
        showMessage('Please enter your medical specialization.');
        return;
      }
      payload.specialization = specialization;
      payload.clinic_name = document.getElementById('reg-clinic').value.trim();
      payload.license_number = document.getElementById('reg-license').value.trim();
      payload.experience_years = Number(document.getElementById('reg-exp').value) || 0;
    }

    const submitBtn = document.getElementById('register-submit');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Creating account...';

    try {
      const data = await apiRequest('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setSession(data.token, data.user);
      window.location.href =
        data.user.role === 'doctor' ? 'doctor-dashboard.html' : 'patient-dashboard.html';
    } catch (err) {
      showMessage(err.message || 'Unable to create account.');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Create MediConnect Account';
    }
  });
})();
