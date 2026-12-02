// @ts-check
/**
 * Project Mafia Authentication & Account Portal
 * Supports Email/Username + Password Sign-In, Create Account (Pending Approval),
 * Forgot Password, and Pending/Rejected/Disabled Account Status screens.
 */
import {
  signInWithIdentifier,
  signInWithGoogle,
  completeGoogleRegistration,
  consumePendingAuthNotice,
  registerAccount,
  resendVerificationEmail,
  requestPasswordReset,
  recheckCurrentAccountStatus,
  logout,
  getCurrentAccountState,
  validateUsername,
  validateEmail,
  validatePasswordStrength
} from '../auth.js';
import { hasUsernameResolverEndpoint } from '../firebase.js';
import { syncPwaInstallUi } from '../pwaInstall.js';
import { escapeHtml, isAlreadyBound } from '../utils.js';

let currentView = 'signin'; // 'signin' | 'signup' | 'forgot'
let busySubmitting = false;

function renderStatusView(accountState) {
  const status = accountState?.status || 'pending';
  const fullName = escapeHtml(accountState?.fullName || accountState?.name || 'Applicant');
  const username = escapeHtml(accountState?.username || '—');
  const email = escapeHtml(accountState?.email || '—');
  const isGoogle = accountState?.authProvider === 'google.com';
  const isSyncFailed = accountState?.emailVerificationSyncFailed === true;
  const isEmailVerified = accountState?.emailVerified === true && !isSyncFailed;
  const needsEmailVerify = status === 'pending' && !isEmailVerified;

  let icon = 'hourglass_top';
  let badgeClass = 'status-badge pending';
  let badgeLabel = 'Pending Approval';
  let heading = 'Pending Admin Approval';
  let description =
    'Your account has been created and submitted for review. An administrator will verify your account and assign your access role before you can enter Project Mafia.';

  if (status === 'rejected') {
    icon = 'block';
    badgeClass = 'status-badge rejected';
    badgeLabel = 'Request Not Approved';
    heading = 'Account Request Not Approved';
    description =
      'Your registration request was not approved. Please contact your Project Mafia administrator if you need assistance.';
  } else if (status === 'disabled') {
    icon = 'person_off';
    badgeClass = 'status-badge disabled';
    badgeLabel = 'Account Disabled';
    heading = 'Account Access Disabled';
    description =
      'Your access to Project Mafia has been disabled by an administrator. Contact your administrator to request reactivation.';
  }

  return `
    <div class="auth-status-card" id="auth-status-panel" data-account-status="${escapeHtml(status)}">
      <div class="auth-status-icon auth-status-${escapeHtml(status)}">
        <span class="material-icons-round">${icon}</span>
      </div>
      <span class="${badgeClass}">${badgeLabel}</span>
      <h2 class="auth-status-heading">${heading}</h2>
      <p class="auth-status-text">${description}</p>

      <div class="auth-account-summary">
        <div class="auth-summary-row">
          <span class="auth-summary-label">Full Name</span>
          <span class="auth-summary-val">${fullName}</span>
        </div>
        <div class="auth-summary-row">
          <span class="auth-summary-label">Username</span>
          <span class="auth-summary-val">@${username}</span>
        </div>
        <div class="auth-summary-row">
          <span class="auth-summary-label">Email</span>
          <span class="auth-summary-val">${email}</span>
        </div>
        <div class="auth-summary-row">
          <span class="auth-summary-label">Email Status</span>
          <span class="auth-summary-val" id="auth-status-email-verified">${isSyncFailed ? 'Verified Locally (Server Sync Needed)' : (isEmailVerified ? (isGoogle ? 'Google Verified' : 'Verified') : 'Unverified (Check Inbox)')}</span>
        </div>
      </div>

      ${needsEmailVerify ? `
        <p class="auth-field-hint" style="margin:8px 0 4px; color:#b45309;">
          ${isSyncFailed
            ? 'Your email appears verified in Firebase Auth, but server synchronization did not complete. Click <strong>Refresh Status</strong> to sync with the server before approval.'
            : `Please click the verification link sent to <strong>${email}</strong> so an administrator can confirm you own this email address before approving access.`}
        </p>
      ` : ''}

      <div id="auth-status-feedback" class="auth-feedback hidden" role="status" aria-live="polite"></div>

      <div class="auth-status-actions">
        ${needsEmailVerify ? `
          <button type="button" class="btn-secondary auth-full-btn" id="btn-resend-verification">
            <span class="material-icons-round">mark_email_unread</span>
            <span>Resend Verification Email</span>
          </button>
        ` : ''}
        <button type="button" class="btn-primary auth-full-btn" id="btn-refresh-account-status">
          <span class="material-icons-round">refresh</span>
          <span>Refresh Status</span>
        </button>
        <button type="button" class="btn-secondary auth-full-btn" id="btn-status-signout">
          <span class="material-icons-round">logout</span>
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  `;
}

function renderGoogleContinueButton() {
  return `
    <div class="auth-divider" role="separator"><span>or</span></div>
    <button type="button" class="btn-google auth-full-btn" id="btn-google-signin">
      <svg class="google-g-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <path fill="#EA4335" d="M12 10.2v3.9h5.4c-.2 1.3-1.5 3.9-5.4 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.4 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.9 9.1-9.3 0-.6-.1-1.1-.2-2H12z"></path>
        <path fill="#34A853" d="M3.6 7.4l3.2 2.4C7.7 7.6 9.7 6 12 6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.4 14.6 2.5 12 2.5c-3.7 0-6.9 2.1-8.4 4.9z"></path>
        <path fill="#FBBC05" d="M12 21.5c2.5 0 4.6-.8 6.2-2.3l-2.9-2.4c-.8.6-1.9 1-3.3 1-3.8 0-5.1-2.5-5.4-3.8l-3.2 2.5C4.9 19.3 8.2 21.5 12 21.5z"></path>
        <path fill="#4285F4" d="M21.1 12.2c0-.6-.1-1.1-.2-2H12v3.9h5.4c-.3 1.4-1.1 2.5-2.1 3.2l2.9 2.4c1.7-1.6 2.9-4.1 2.9-7.5z"></path>
      </svg>
      <span>Continue with Google</span>
    </button>
  `;
}

function renderGoogleUsernameOnboarding(accountState) {
  const email = escapeHtml(accountState?.email || '—');
  const fullName = escapeHtml(accountState?.fullName || accountState?.name || '');

  return `
    <div class="auth-google-onboarding" id="auth-google-onboarding" data-onboarding-uid="${escapeHtml(accountState?.uid || '')}">
      <div class="auth-status-card" style="margin-bottom:8px;">
        <span class="status-badge info">Google Account Verified</span>
        <h2 class="auth-status-heading">Complete Registration</h2>
        <p class="auth-status-text">
          Choose a unique username to submit your account for Project Mafia administrator approval.
        </p>
      </div>

      <form id="auth-google-complete-form" class="auth-form" novalidate>
        <div class="auth-account-summary">
          <div class="auth-summary-row">
            <span class="auth-summary-label">Google Email</span>
            <span class="auth-summary-val">${email}</span>
          </div>
        </div>

        <div class="auth-field-group">
          <label class="form-label" for="auth-google-fullname">Full Name *</label>
          <input
            id="auth-google-fullname"
            name="fullName"
            type="text"
            class="form-input auth-input"
            value="${fullName}"
            placeholder="e.g. Rahul Sharma"
            autocomplete="name"
            required
          />
        </div>

        <div class="auth-field-group">
          <label class="form-label" for="auth-google-username">Choose Username *</label>
          <input
            id="auth-google-username"
            name="username"
            type="text"
            class="form-input auth-input"
            placeholder="e.g. rahul_sharma"
            autocomplete="off"
            required
          />
          <div id="auth-google-username-preview" class="auth-field-hint">
            3–30 lowercase letters, numbers, hyphens (-) or underscores (_). No periods.
          </div>
        </div>

        <div id="auth-google-feedback" class="auth-feedback hidden" role="alert" aria-live="polite"></div>

        <button type="submit" class="btn-primary auth-full-btn" id="btn-google-complete-submit">
          <span class="material-icons-round">person_add</span>
          <span>Submit for Approval</span>
        </button>

        <button type="button" class="btn-secondary auth-full-btn" id="btn-google-cancel-signout">
          <span class="material-icons-round">logout</span>
          <span>Cancel &amp; Sign Out</span>
        </button>
      </form>
    </div>
  `;
}

function renderSignInForm() {
  const supportsUsername = hasUsernameResolverEndpoint();
  const identifierLabel = supportsUsername ? 'Email Address or Username' : 'Email Address';
  const identifierPlaceholder = supportsUsername
    ? 'e.g. name@example.com or rahul_sharma'
    : 'e.g. name@example.com';

  return `
    <form id="auth-signin-form" class="auth-form" novalidate>
      <div class="auth-field-group">
        <label class="form-label" for="auth-signin-identifier">${identifierLabel}</label>
        <input
          id="auth-signin-identifier"
          name="identifier"
          type="${supportsUsername ? 'text' : 'email'}"
          class="form-input auth-input"
          placeholder="${identifierPlaceholder}"
          autocomplete="username"
          required
        />
        ${!supportsUsername ? '<div class="auth-field-hint" id="auth-username-unavailable-notice">Username login is temporarily unavailable. Please sign in using your email address.</div>' : ''}
      </div>

      <div class="auth-field-group">
        <div class="auth-label-row">
          <label class="form-label" for="auth-signin-password">Password</label>
          <button type="button" class="auth-link-btn" id="btn-goto-forgot">Forgot password?</button>
        </div>
        <div class="auth-password-wrap">
          <input
            id="auth-signin-password"
            name="password"
            type="password"
            class="form-input auth-input"
            placeholder="Enter your password"
            autocomplete="current-password"
            required
          />
          <button
            type="button"
            class="auth-eye-btn"
            data-toggle-password="auth-signin-password"
            aria-label="Show password"
          >
            <span class="material-icons-round">visibility</span>
          </button>
        </div>
      </div>

      <div id="auth-signin-feedback" class="auth-feedback hidden" role="alert" aria-live="polite"></div>

      <button type="submit" class="btn-primary auth-full-btn" id="btn-signin-submit">
        <span class="material-icons-round">login</span>
        <span>Sign In</span>
      </button>

      ${renderGoogleContinueButton()}

      <div class="auth-switch-hint">
        Need a team account?
        <button type="button" class="auth-link-btn" data-switch-view="signup">Create Account</button>
      </div>
    </form>
  `;
}

function renderSignUpForm() {
  return `
    <form id="auth-signup-form" class="auth-form" novalidate>
      <div class="auth-field-group">
        <label class="form-label" for="auth-signup-fullname">Full Name *</label>
        <input
          id="auth-signup-fullname"
          name="fullName"
          type="text"
          class="form-input auth-input"
          placeholder="e.g. Rahul Sharma"
          autocomplete="name"
          required
        />
      </div>

      <div class="auth-field-group">
        <label class="form-label" for="auth-signup-username">Username *</label>
        <input
          id="auth-signup-username"
          name="username"
          type="text"
          class="form-input auth-input"
          placeholder="e.g. rahul_sharma"
          autocomplete="off"
          required
        />
        <div id="auth-username-preview" class="auth-field-hint">
          3–30 lowercase letters, numbers, hyphens (-) or underscores (_). No periods.
        </div>
      </div>

      <div class="auth-field-group">
        <label class="form-label" for="auth-signup-email">Email Address *</label>
        <input
          id="auth-signup-email"
          name="email"
          type="email"
          class="form-input auth-input"
          placeholder="e.g. rahul@example.com"
          autocomplete="email"
          required
        />
      </div>

      <div class="auth-field-group">
        <label class="form-label" for="auth-signup-password">Password *</label>
        <div class="auth-password-wrap">
          <input
            id="auth-signup-password"
            name="password"
            type="password"
            class="form-input auth-input"
            placeholder="Minimum 8 characters with letter & number"
            autocomplete="new-password"
            required
          />
          <button
            type="button"
            class="auth-eye-btn"
            data-toggle-password="auth-signup-password"
            aria-label="Show password"
          >
            <span class="material-icons-round">visibility</span>
          </button>
        </div>
        <div class="auth-strength-wrap" id="auth-pw-strength-wrap">
          <div class="auth-strength-track">
            <div class="auth-strength-bar" id="auth-pw-strength-bar"></div>
          </div>
          <span class="auth-strength-label" id="auth-pw-strength-label">Password strength: —</span>
        </div>
        <div class="auth-pw-rules" id="auth-pw-rules">
          <span data-rule="minLength">8+ chars</span>
          <span data-rule="hasLetter">Letter</span>
          <span data-rule="hasNumberOrSymbol">Number / Symbol</span>
        </div>
      </div>

      <div class="auth-field-group">
        <label class="form-label" for="auth-signup-confirm">Confirm Password *</label>
        <div class="auth-password-wrap">
          <input
            id="auth-signup-confirm"
            name="confirmPassword"
            type="password"
            class="form-input auth-input"
            placeholder="Re-enter your password"
            autocomplete="new-password"
            required
          />
          <button
            type="button"
            class="auth-eye-btn"
            data-toggle-password="auth-signup-confirm"
            aria-label="Show confirm password"
          >
            <span class="material-icons-round">visibility</span>
          </button>
        </div>
        <div id="auth-pw-match-hint" class="auth-field-hint"></div>
      </div>

      <div id="auth-signup-feedback" class="auth-feedback hidden" role="alert" aria-live="polite"></div>

      <button type="submit" class="btn-primary auth-full-btn" id="btn-signup-submit">
        <span class="material-icons-round">person_add</span>
        <span>Create Account</span>
      </button>

      ${renderGoogleContinueButton()}

      <p class="auth-approval-note">
        New accounts start in <strong>Pending Approval</strong> and require administrator approval before access is granted.
      </p>
    </form>
  `;
}

function renderForgotForm() {
  const supportsUsername = hasUsernameResolverEndpoint();
  return `
    <form id="auth-forgot-form" class="auth-form" novalidate>
      <div class="auth-forgot-header">
        <button type="button" class="auth-link-btn" id="btn-forgot-back">
          <span class="material-icons-round" style="font-size:16px;">arrow_back</span>
          <span>Back to Sign In</span>
        </button>
        <h2 class="auth-forgot-title">Reset Password</h2>
        <p class="auth-forgot-sub">
          Enter your registered ${supportsUsername ? 'email address or username' : 'email address'}. If a matching account exists, we will email a password reset link.
        </p>
      </div>

      <div class="auth-field-group">
        <label class="form-label" for="auth-forgot-identifier">${supportsUsername ? 'Email Address or Username' : 'Email Address'}</label>
        <input
          id="auth-forgot-identifier"
          name="identifier"
          type="${supportsUsername ? 'text' : 'email'}"
          class="form-input auth-input"
          placeholder="${supportsUsername ? 'e.g. name@example.com or rahul_sharma' : 'e.g. name@example.com'}"
          autocomplete="username"
          required
        />
      </div>

      <div id="auth-forgot-feedback" class="auth-feedback hidden" role="status" aria-live="polite"></div>

      <button type="submit" class="btn-primary auth-full-btn" id="btn-forgot-submit">
        <span class="material-icons-round">mark_email_read</span>
        <span>Send Reset Link</span>
      </button>
    </form>
  `;
}

export function renderLoginPage(accountState = getCurrentAccountState()) {
  const showUsernameOnboarding = Boolean(accountState && accountState.status === 'needs_username');
  const showStatusView = Boolean(
    accountState &&
    ['pending', 'rejected', 'disabled'].includes(accountState.status)
  );

  let bodyHtml;
  if (showUsernameOnboarding) {
    bodyHtml = renderGoogleUsernameOnboarding(accountState);
  } else if (showStatusView) {
    bodyHtml = renderStatusView(accountState);
  } else {
    const showTabs = currentView === 'signin' || currentView === 'signup';
    const tabsHtml = showTabs ? `
      <div class="auth-mode-tabs" role="tablist">
        <button
          type="button"
          class="auth-mode-tab ${currentView === 'signin' ? 'active' : ''}"
          data-auth-tab="signin"
          role="tab"
          aria-selected="${currentView === 'signin'}"
        >Sign In</button>
        <button
          type="button"
          class="auth-mode-tab ${currentView === 'signup' ? 'active' : ''}"
          data-auth-tab="signup"
          role="tab"
          aria-selected="${currentView === 'signup'}"
        >Create Account</button>
      </div>
    ` : '';

    const activeForm = currentView === 'signup'
      ? renderSignUpForm()
      : currentView === 'forgot'
        ? renderForgotForm()
        : renderSignInForm();

    bodyHtml = `${tabsHtml}${activeForm}`;
  }

  return `
    <div class="login-wrapper">
      <div class="login-container auth-card">
        <div class="login-header">
          <div class="login-logo-img-wrapper">
            <img src="./logo.png" alt="Project Mafia" class="login-logo-img" />
          </div>
          <h1 class="login-title">Project Mafia</h1>
          <p class="login-subtitle">Workshop Operations &amp; Business Portal</p>
        </div>

        <div id="auth-portal-body">
          ${bodyHtml}
        </div>

        <div id="pwa-login-install-slot" class="pwa-login-install-slot hidden">
          <button type="button" class="btn-secondary auth-full-btn pwa-login-install-btn" id="btn-login-install-app">
            <span class="material-icons-round">install_mobile</span>
            <span id="btn-login-install-label">Install App</span>
          </button>
          <p id="pwa-login-install-hint" class="pwa-login-install-hint hidden"></p>
        </div>

        <div class="login-footer-info">
          <span class="material-icons-round" style="font-size:14px;">verified_user</span>
          <span>Secured by Firebase Authentication &amp; Admin Role Approval</span>
        </div>
      </div>
    </div>
  `;
}

function getErrorMessage(err, fallback) {
  const msg = /** @type {any} */ (err)?.message;
  return typeof msg === 'string' && msg.trim() ? msg : fallback;
}

function setFeedback(el, message, type = 'error') {
  if (!el) return;
  if (!message) {
    el.className = 'auth-feedback hidden';
    el.textContent = '';
    return;
  }
  el.className = `auth-feedback auth-feedback-${type}`;
  el.textContent = message;
}

function setSubmitButtonLoading(btn, isLoading, defaultLabel, loadingLabel) {
  if (!btn) return;
  btn.disabled = isLoading;
  const span = btn.querySelector('span:last-child');
  if (span) {
    span.textContent = isLoading ? loadingLabel : defaultLabel;
  }
}

function rerenderLoginOverlay(accountState = getCurrentAccountState()) {
  const overlay = document.getElementById('login-overlay-root');
  if (!overlay) return;
  const existingOnboarding = document.getElementById('auth-google-onboarding');
  if (
    accountState?.status === 'needs_username' &&
    existingOnboarding &&
    existingOnboarding.getAttribute('data-onboarding-uid') === String(accountState.uid || '')
  ) {
    return;
  }
  overlay.innerHTML = renderLoginPage(accountState);
  initLoginPage();
}

function bindPasswordToggles(root) {
  root.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-password');
      const input = targetId ? document.getElementById(targetId) : null;
      if (!input) return;
      const isMasked = input.getAttribute('type') === 'password';
      input.setAttribute('type', isMasked ? 'text' : 'password');
      btn.setAttribute('aria-label', isMasked ? 'Hide password' : 'Show password');
      const icon = btn.querySelector('.material-icons-round');
      if (icon) icon.textContent = isMasked ? 'visibility_off' : 'visibility';
    });
  });
}

function updateSignupLiveIndicators() {
  const pwInput = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-signup-password'));
  const confirmInput = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-signup-confirm'));
  const usernameInput = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-signup-username'));

  if (usernameInput) {
    const previewEl = document.getElementById('auth-username-preview');
    const raw = usernameInput.value;
    if (!raw.trim()) {
      if (previewEl) {
        previewEl.textContent = '3–30 lowercase letters, numbers, hyphens (-) or underscores (_). No periods.';
        previewEl.className = 'auth-field-hint';
      }
    } else {
      const check = validateUsername(raw);
      if (previewEl) {
        previewEl.textContent = check.valid
          ? `Username will be saved as: @${check.normalized}`
          : check.error;
        previewEl.className = `auth-field-hint ${check.valid ? 'valid' : 'invalid'}`;
      }
    }
  }

  if (pwInput) {
    const res = validatePasswordStrength(pwInput.value);
    const bar = document.getElementById('auth-pw-strength-bar');
    const label = document.getElementById('auth-pw-strength-label');
    const rules = document.getElementById('auth-pw-rules');
    const pct = pwInput.value ? Math.max(20, (res.score / 4) * 100) : 0;

    if (bar) {
      bar.style.width = `${pct}%`;
      bar.dataset.score = String(res.score);
    }
    if (label) {
      label.textContent = pwInput.value ? `Password strength: ${res.label}` : 'Password strength: —';
    }
    if (rules) {
      ['minLength', 'hasLetter', 'hasNumberOrSymbol'].forEach((ruleKey) => {
        const pill = rules.querySelector(`[data-rule="${ruleKey}"]`);
        if (pill) pill.classList.toggle('met', Boolean(res.checks[ruleKey]));
      });
    }
  }

  if (confirmInput && pwInput) {
    const hint = document.getElementById('auth-pw-match-hint');
    if (!confirmInput.value) {
      if (hint) {
        hint.textContent = '';
        hint.className = 'auth-field-hint';
      }
    } else if (confirmInput.value === pwInput.value) {
      if (hint) {
        hint.textContent = 'Passwords match.';
        hint.className = 'auth-field-hint valid';
      }
    } else if (hint) {
      hint.textContent = 'Passwords do not match yet.';
      hint.className = 'auth-field-hint invalid';
    }
  }
}

export function initLoginPage() {
  const overlay = document.getElementById('login-overlay-root');
  if (!overlay) return;

  bindPasswordToggles(overlay);
  syncPwaInstallUi();

  const pendingNotice = consumePendingAuthNotice();
  if (pendingNotice) {
    const noticeBox =
      document.getElementById('auth-signin-feedback') ||
      document.getElementById('auth-signup-feedback') ||
      document.getElementById('auth-google-feedback') ||
      document.getElementById('auth-status-feedback');
    setFeedback(noticeBox, pendingNotice);
  }

  // Tab & view navigation
  overlay.querySelectorAll('[data-auth-tab], [data-switch-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetView = btn.getAttribute('data-auth-tab') || btn.getAttribute('data-switch-view');
      if (targetView && ['signin', 'signup', 'forgot'].includes(targetView)) {
        currentView = targetView;
        rerenderLoginOverlay(null);
      }
    });
  });

  document.getElementById('btn-goto-forgot')?.addEventListener('click', () => {
    currentView = 'forgot';
    rerenderLoginOverlay(null);
  });

  document.getElementById('btn-forgot-back')?.addEventListener('click', () => {
    currentView = 'signin';
    rerenderLoginOverlay(null);
  });

  // Sign-In handler
  const signInForm = document.getElementById('auth-signin-form');
  if (signInForm) {
    signInForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busySubmitting) return;
      const feedbackEl = document.getElementById('auth-signin-feedback');
      const submitBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('btn-signin-submit'));
      const idInput = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-signin-identifier'));
      const pwInput = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-signin-password'));

      const identifier = idInput?.value?.trim() || '';
      const password = pwInput?.value || '';
      setFeedback(feedbackEl, '');

      if (!identifier || !password) {
        const missingMsg = hasUsernameResolverEndpoint()
          ? 'Please enter your email or username and password.'
          : 'Please enter your email address and password.';
        setFeedback(feedbackEl, missingMsg);
        return;
      }

      busySubmitting = true;
      setSubmitButtonLoading(submitBtn, true, 'Sign In', 'Signing In...');
      try {
        const res = await signInWithIdentifier(identifier, password);
        if (res.status !== 'approved') {
          rerenderLoginOverlay(res.account || getCurrentAccountState());
        }
      } catch (err) {
        setFeedback(feedbackEl, getErrorMessage(err, 'Sign in failed. Please check your credentials.'));
      } finally {
        busySubmitting = false;
        setSubmitButtonLoading(submitBtn, false, 'Sign In', 'Signing In...');
      }
    });
  }

  // Create Account handler
  const signUpForm = document.getElementById('auth-signup-form');
  if (signUpForm) {
    const usernameInput = document.getElementById('auth-signup-username');
    const pwInput = document.getElementById('auth-signup-password');
    const confirmInput = document.getElementById('auth-signup-confirm');

    usernameInput?.addEventListener('input', updateSignupLiveIndicators);
    pwInput?.addEventListener('input', updateSignupLiveIndicators);
    confirmInput?.addEventListener('input', updateSignupLiveIndicators);

    signUpForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busySubmitting) return;

      const feedbackEl = document.getElementById('auth-signup-feedback');
      const submitBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('btn-signup-submit'));
      const fullName = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-signup-fullname'))?.value || '';
      const username = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-signup-username'))?.value || '';
      const email = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-signup-email'))?.value || '';
      const password = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-signup-password'))?.value || '';
      const confirmPassword = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-signup-confirm'))?.value || '';

      setFeedback(feedbackEl, '');

      const uCheck = validateUsername(username);
      if (!uCheck.valid) {
        setFeedback(feedbackEl, uCheck.error);
        return;
      }
      const eCheck = validateEmail(email);
      if (!eCheck.valid) {
        setFeedback(feedbackEl, eCheck.error);
        return;
      }
      const pwCheck = validatePasswordStrength(password);
      if (!pwCheck.valid) {
        setFeedback(feedbackEl, pwCheck.error);
        return;
      }
      if (password !== confirmPassword) {
        setFeedback(feedbackEl, 'Password and Confirm Password do not match.');
        return;
      }

      busySubmitting = true;
      setSubmitButtonLoading(submitBtn, true, 'Create Account', 'Creating Account...');
      try {
        const res = await registerAccount({
          fullName,
          username: uCheck.normalized,
          email: eCheck.normalized,
          password,
          confirmPassword
        });
        rerenderLoginOverlay(res.account || getCurrentAccountState());
        if (res.verificationEmailSent) {
          setFeedback(
            document.getElementById('auth-status-feedback'),
            `Verification email sent to ${eCheck.normalized}. Verify your email to help the admin confirm your request.`,
            'info'
          );
        }
      } catch (err) {
        setFeedback(feedbackEl, getErrorMessage(err, 'Unable to create account.'));
      } finally {
        busySubmitting = false;
        setSubmitButtonLoading(submitBtn, false, 'Create Account', 'Creating Account...');
      }
    });
  }

  // Continue with Google button (both Sign In and Create Account views)
  const googleBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('btn-google-signin'));
  if (googleBtn) {
    googleBtn.addEventListener('click', async () => {
      if (busySubmitting) return;
      const feedbackEl =
        document.getElementById('auth-signin-feedback') ||
        document.getElementById('auth-signup-feedback');
      setFeedback(feedbackEl, '');

      busySubmitting = true;
      setSubmitButtonLoading(googleBtn, true, 'Continue with Google', 'Connecting to Google...');
      try {
        const res = await signInWithGoogle();
        if (res.redirected) {
          setFeedback(feedbackEl, 'Redirecting to Google sign-in...', 'info');
          return;
        }
        if (res.status !== 'approved') {
          rerenderLoginOverlay(res.account || getCurrentAccountState());
        }
      } catch (err) {
        setFeedback(feedbackEl, getErrorMessage(err, 'Google Sign-In failed. Please try again.'));
      } finally {
        busySubmitting = false;
        setSubmitButtonLoading(googleBtn, false, 'Continue with Google', 'Connecting to Google...');
      }
    });
  }

  // Missing-username completion form for new Google registrations
  const googleCompleteForm = document.getElementById('auth-google-complete-form');
  if (googleCompleteForm) {
    const googleUsernameInput = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-google-username'));
    const googlePreview = document.getElementById('auth-google-username-preview');
    googleUsernameInput?.addEventListener('input', () => {
      const raw = googleUsernameInput.value;
      if (!googlePreview) return;
      if (!raw.trim()) {
        googlePreview.textContent = '3–30 lowercase letters, numbers, hyphens (-) or underscores (_). No periods.';
        googlePreview.className = 'auth-field-hint';
      } else {
        const check = validateUsername(raw);
        googlePreview.textContent = check.valid
          ? `Username will be saved as: @${check.normalized}`
          : check.error;
        googlePreview.className = `auth-field-hint ${check.valid ? 'valid' : 'invalid'}`;
      }
    });

    googleCompleteForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busySubmitting) return;
      const feedbackEl = document.getElementById('auth-google-feedback');
      const submitBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('btn-google-complete-submit'));
      const fullName = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-google-fullname'))?.value || '';
      const username = googleUsernameInput?.value || '';
      setFeedback(feedbackEl, '');

      const uCheck = validateUsername(username);
      if (!uCheck.valid) {
        setFeedback(feedbackEl, uCheck.error);
        return;
      }

      busySubmitting = true;
      setSubmitButtonLoading(submitBtn, true, 'Submit for Approval', 'Submitting...');
      try {
        const res = await completeGoogleRegistration({
          fullName,
          username: uCheck.normalized
        });
        if (res.status !== 'approved') {
          rerenderLoginOverlay(res.account || getCurrentAccountState());
        }
      } catch (err) {
        setFeedback(feedbackEl, getErrorMessage(err, 'Unable to complete Google registration.'));
      } finally {
        busySubmitting = false;
        setSubmitButtonLoading(submitBtn, false, 'Submit for Approval', 'Submitting...');
      }
    });
  }

  const googleCancelBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('btn-google-cancel-signout'));
  if (googleCancelBtn) {
    googleCancelBtn.addEventListener('click', async () => {
      googleCancelBtn.disabled = true;
      currentView = 'signin';
      try {
        await logout();
      } finally {
        googleCancelBtn.disabled = false;
      }
    });
  }

  // Forgot Password handler
  const forgotForm = document.getElementById('auth-forgot-form');
  if (forgotForm) {
    forgotForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busySubmitting) return;
      const feedbackEl = document.getElementById('auth-forgot-feedback');
      const submitBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('btn-forgot-submit'));
      const identifier = /** @type {HTMLInputElement|null} */ (document.getElementById('auth-forgot-identifier'))?.value?.trim() || '';

      setFeedback(feedbackEl, '');
      if (!identifier) {
        const msg = hasUsernameResolverEndpoint()
          ? 'Please enter your email address or username.'
          : 'Please enter your registered email address.';
        setFeedback(feedbackEl, msg);
        return;
      }

      busySubmitting = true;
      setSubmitButtonLoading(submitBtn, true, 'Send Reset Link', 'Sending...');
      try {
        const res = await requestPasswordReset(identifier);
        setFeedback(feedbackEl, res.message, 'success');
      } catch (err) {
        setFeedback(feedbackEl, getErrorMessage(err, 'Unable to send reset link.'));
      } finally {
        busySubmitting = false;
        setSubmitButtonLoading(submitBtn, false, 'Send Reset Link', 'Sending...');
      }
    });
  }

  // Account Status screen handlers (Pending / Rejected / Disabled)
  const resendVerifyBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('btn-resend-verification'));
  if (resendVerifyBtn) {
    resendVerifyBtn.addEventListener('click', async () => {
      const feedbackEl = document.getElementById('auth-status-feedback');
      setSubmitButtonLoading(resendVerifyBtn, true, 'Resend Verification Email', 'Sending...');
      try {
        const res = await resendVerificationEmail();
        if (res.alreadyVerified) {
          rerenderLoginOverlay(getCurrentAccountState());
        }
        const feedbackType = res.syncedToServer === false ? 'error' : 'success';
        setFeedback(document.getElementById('auth-status-feedback') || feedbackEl, res.message, feedbackType);
      } catch (err) {
        setFeedback(feedbackEl, getErrorMessage(err, 'Unable to send verification email right now.'));
      } finally {
        setSubmitButtonLoading(resendVerifyBtn, false, 'Resend Verification Email', 'Sending...');
      }
    });
  }

  const refreshBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('btn-refresh-account-status'));
  if (refreshBtn) {
    refreshBtn.addEventListener('click', async () => {
      const feedbackEl = document.getElementById('auth-status-feedback');
      setSubmitButtonLoading(refreshBtn, true, 'Refresh Status', 'Checking...');
      try {
        const res = await recheckCurrentAccountStatus();
        if (res.status !== 'approved') {
          rerenderLoginOverlay(res.account || getCurrentAccountState());
          const updatedFeedback = document.getElementById('auth-status-feedback');
          if (res.account?.emailVerificationSyncFailed) {
            setFeedback(
              updatedFeedback,
              'Your email appears verified locally, but server verification synchronization failed. Please try Refresh Status again.',
              'error'
            );
          } else {
            setFeedback(
              updatedFeedback,
              res.status === 'pending'
                ? 'Your account is still awaiting administrator approval.'
                : `Current account status: ${res.status}.`,
              'info'
            );
          }
        }
      } catch (err) {
        setFeedback(feedbackEl, getErrorMessage(err, 'Unable to check status offline.'));
      } finally {
        setSubmitButtonLoading(refreshBtn, false, 'Refresh Status', 'Checking...');
      }
    });
  }

  const signOutBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('btn-status-signout'));
  if (signOutBtn) {
    signOutBtn.addEventListener('click', async () => {
      signOutBtn.disabled = true;
      currentView = 'signin';
      try {
        await logout();
      } finally {
        signOutBtn.disabled = false;
      }
    });
  }

  // Re-bind live auth status listener once per page session
  if (typeof window !== 'undefined' && !isAlreadyBound(document.body, 'loginAuthChangeBound')) {
    window.addEventListener('pm-auth-changed', (e) => {
      const detail = /** @type {CustomEvent} */ (e).detail || {};
      const loginOverlay = document.getElementById('login-overlay-root');
      if (!loginOverlay || loginOverlay.classList.contains('hidden')) return;
      if (detail.status === 'approved') return;
      if (detail.status === 'unauthenticated') {
        currentView = 'signin';
      }
      rerenderLoginOverlay(getCurrentAccountState());
    });
  }
}

export function resetLoginViewForTests() {
  currentView = 'signin';
  busySubmitting = false;
}
