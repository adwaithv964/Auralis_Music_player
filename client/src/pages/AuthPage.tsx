import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../context/useAuth';
import { useConnectivity } from '../services/useConnectivity';
import styles from './AuthPage.module.css';

type ResetMethod = 'email_otp' | 'security_question' | 'recovery_code';
type ResetStep = 'identify' | 'verify' | 'reset';

const DEFAULT_QUESTIONS = [
  'What was the name of your first favorite song or album?',
  'In what city or town did you grow up?',
  'What was the name of your childhood best friend?',
  'What was the name of your first school?',
  'What was the model of your first phone or music player?',
] as const;

async function readJsonSafe<T>(res: Response, fallbackMsg: string): Promise<T> {
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    throw new Error(`${fallbackMsg} (${res.status})`);
  }
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || fallbackMsg);
  }
  return data;
}

export function AuthPage() {
  const { login, register } = useAuth();
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [regQuestionChoice, setRegQuestionChoice] = useState<string>(DEFAULT_QUESTIONS[0]);
  const [regCustomQuestion, setRegCustomQuestion] = useState('');
  const [regAnswer, setRegAnswer] = useState('');
  const [regChallengeId, setRegChallengeId] = useState('');
  const [regCode, setRegCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Forgot-password state
  const [resetStep, setResetStep] = useState<ResetStep>('identify');
  const [resetMethod, setResetMethod] = useState<ResetMethod>('security_question');
  const [emailOtpEnabled, setEmailOtpEnabled] = useState(false);
  const [presetQuestions, setPresetQuestions] = useState<readonly string[]>(DEFAULT_QUESTIONS);
  const [loadedQuestion, setLoadedQuestion] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [proof, setProof] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const conn = useConnectivity();
  const isOffline = conn.probeFailed;
  const [dbMode, setDbMode] = useState<'primary' | 'local-fallback' | 'disconnected' | null>(null);

  useEffect(() => {
    if (isOffline) return;
    const ctrl = new AbortController();
    fetch('/api/readyz', { signal: ctrl.signal })
      .then((res) => (res.ok || res.status === 503 ? res.json() : null))
      .then((data: { dbMode?: 'primary' | 'local-fallback' | 'disconnected' } | null) => {
        if (!ctrl.signal.aborted && data?.dbMode) {
          setDbMode(data.dbMode);
        }
      })
      .catch(() => {
        // non-fatal readiness probe
      });
    return () => ctrl.abort();
  }, [isOffline]);

  useEffect(() => {
    if (isOffline || mode !== 'forgot') return;
    const ctrl = new AbortController();
    fetch('/api/auth/password-reset/capabilities', { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            emailOtpEnabled?: boolean;
            methods?: ResetMethod[];
            presetQuestions?: string[];
          } | null,
        ) => {
          if (ctrl.signal.aborted || !data) return;
          const otpOn = Boolean(data.emailOtpEnabled);
          setEmailOtpEnabled(otpOn);
          if (Array.isArray(data.presetQuestions) && data.presetQuestions.length > 0) {
            setPresetQuestions(data.presetQuestions);
          }
          if (otpOn) {
            setResetMethod('email_otp');
          } else {
            setResetMethod((prev) => (prev === 'email_otp' ? 'security_question' : prev));
          }
        },
      )
      .catch(() => {
        // keep defaults
      });
    return () => ctrl.abort();
  }, [isOffline, mode]);

  const enterForgotMode = () => {
    setMode('forgot');
    setResetStep('identify');
    setLoadedQuestion('');
    setChallengeId('');
    setProof('');
    setResetToken('');
    setNewPassword('');
    setConfirmPassword('');
    setError(null);
    setNotice(null);
  };

  const sendRegistrationCode = async () => {
    const res = await fetch('/api/auth/register/email-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim() }),
    });
    const data = await readJsonSafe<{ challengeId: string }>(res, 'Could not send the verification code');
    setRegChallengeId(data.challengeId);
    setRegCode('');
    setNotice(`We sent a 6-digit code to ${email.trim()}. Check your spam folder too.`);
  };

  const handleResendCode = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await sendRegistrationCode();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login(email.trim(), password);
      } else {
        const selectedQuestion =
          regQuestionChoice === 'skip'
            ? ''
            : regQuestionChoice === 'custom'
              ? regCustomQuestion.trim()
              : regQuestionChoice;

        if (selectedQuestion && regAnswer.trim().length < 3) {
          throw new Error('Security answer must be at least 3 characters (or choose Skip for now)');
        }

        if (!regChallengeId) {
          await sendRegistrationCode();
          return;
        }

        await register(username.trim(), email.trim(), password, {
          emailCode: regCode.trim(),
          emailChallengeId: regChallengeId,
          ...(selectedQuestion ? { securityQuestion: selectedQuestion, securityAnswer: regAnswer } : {}),
        });
      }
    } catch (err) {
      setError((err as Error).message || 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleInitiateReset = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Please enter your email address');
      return;
    }

    if (resetMethod === 'recovery_code') {
      setResetStep('verify');
      setProof('');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/password-reset/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmedEmail, method: resetMethod }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        challengeId?: string | null;
        question?: string;
        message?: string;
      }>(res, 'Could not start verification');

      if (resetMethod === 'security_question') {
        setLoadedQuestion(data.question || '');
      } else {
        setChallengeId(data.challengeId || '');
        setNotice(data.message || 'Check your email for the 6-digit verification code.');
      }
      setProof('');
      setResetStep('verify');
    } catch (err) {
      setError((err as Error).message || 'Could not start verification');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyReset = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/password-reset/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(),
          method: resetMethod,
          proof,
          challengeId,
        }),
      });
      const data = await readJsonSafe<{ verified?: boolean; resetToken?: string }>(
        res,
        'Verification failed',
      );
      if (!data.verified || !data.resetToken) {
        throw new Error('Verification failed');
      }
      setResetToken(data.resetToken);
      setNotice('Identity verified. Choose a new password below.');
      setResetStep('reset');
    } catch (err) {
      setError((err as Error).message || 'Verification failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCompleteReset = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/password-reset/complete', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(),
          resetToken,
          newPassword,
        }),
      });
      const data = await readJsonSafe<{ ok?: boolean; recoveryCodeConsumed?: boolean }>(
        res,
        'Could not reset password',
      );

      setMode('login');
      setPassword('');
      setResetStep('identify');
      setResetToken('');
      setNewPassword('');
      setConfirmPassword('');
      setNotice(
        data.recoveryCodeConsumed
          ? 'Password updated. Sign in with your new password. Your used backup recovery code has been retired — generate a new one in Settings.'
          : 'Password updated. Sign in with your new password.',
      );
    } catch (err) {
      setError((err as Error).message || 'Could not reset password');
    } finally {
      setSubmitting(false);
    }
  };

  const availableMethods: { id: ResetMethod; label: string }[] = [
    ...(emailOtpEnabled ? [{ id: 'email_otp' as const, label: 'Email code' }] : []),
    { id: 'security_question', label: 'Security question' },
    { id: 'recovery_code', label: 'Recovery code' },
  ];

  return (
    <main className={styles.screen}>
      <section className={styles.card} aria-label="Sign in to Auralis">
        <div className={styles.brandRow}>
          <div className={styles.brandMark} aria-hidden="true">
            A
          </div>
          <div>
            <h1 className={styles.brandTitle}>Auralis</h1>
            <p className={styles.brandSub}>Malayalam-first music player</p>
          </div>
        </div>

        {isOffline && (
          <div
            data-testid="offline-banner"
            role="status"
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-base)',
              color: 'var(--text-primary)',
              fontSize: 13,
            }}
          >
            Offline — cached shell loaded. Reconnect to sign in or stream music.
          </div>
        )}

        {!isOffline && dbMode === 'local-fallback' && (
          <div
            data-testid="local-db-banner"
            role="status"
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-base)',
              color: 'var(--text-secondary)',
              fontSize: 13,
              lineHeight: 1.45,
            }}
          >
            Local dev database active: MongoDB Atlas could not be reached from this IP/VPN (check Atlas Network Access). Cloud accounts are unavailable here; create or use a local dev account.
          </div>
        )}

        {mode !== 'forgot' ? (
          <>
            <div className={styles.tabs} role="tablist" aria-label="Authentication mode">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                className={`${styles.tabBtn} ${mode === 'login' ? styles.tabBtnActive : ''}`}
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'register'}
                className={`${styles.tabBtn} ${mode === 'register' ? styles.tabBtnActive : ''}`}
                onClick={() => {
                  setMode('register');
                  setError(null);
                  setNotice(null);
                }}
              >
                Create account
              </button>
            </div>

            <form className={styles.form} onSubmit={(e) => void handleAuthSubmit(e)}>
              {mode === 'register' && (
                <div className={styles.field}>
                  <label htmlFor="auth-username" className={styles.label}>
                    Display name
                  </label>
                  <input
                    id="auth-username"
                    type="text"
                    required
                    className={styles.input}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="username"
                  />
                </div>
              )}

              <div className={styles.field}>
                <label htmlFor="auth-email" className={styles.label}>
                  Email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  className={styles.input}
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setRegChallengeId('');
                  }}
                  autoComplete="email"
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="auth-password" className={styles.label}>
                  Password
                </label>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={mode === 'register' ? 8 : 6}
                  className={styles.input}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                />
              </div>

              {mode === 'register' && (
                <>
                  <div className={styles.field}>
                    <label htmlFor="reg-security-question" className={styles.label}>
                      Account recovery question (free, no external service)
                    </label>
                    <select
                      id="reg-security-question"
                      className={styles.input}
                      value={regQuestionChoice}
                      onChange={(e) => setRegQuestionChoice(e.target.value)}
                    >
                      {presetQuestions.map((q) => (
                        <option key={q} value={q}>
                          {q}
                        </option>
                      ))}
                      <option value="custom">Write a custom question...</option>
                      <option value="skip">Skip for now (use backup code only)</option>
                    </select>
                  </div>

                  {regQuestionChoice === 'custom' && (
                    <div className={styles.field}>
                      <label htmlFor="reg-custom-question" className={styles.label}>
                        Custom security question
                      </label>
                      <input
                        id="reg-custom-question"
                        type="text"
                        required
                        minLength={5}
                        maxLength={200}
                        className={styles.input}
                        value={regCustomQuestion}
                        onChange={(e) => setRegCustomQuestion(e.target.value)}
                      />
                    </div>
                  )}

                  {regQuestionChoice !== 'skip' && (
                    <div className={styles.field}>
                      <label htmlFor="reg-security-answer" className={styles.label}>
                        Security answer
                      </label>
                      <input
                        id="reg-security-answer"
                        type="text"
                        required
                        minLength={3}
                        maxLength={120}
                        className={styles.input}
                        value={regAnswer}
                        onChange={(e) => setRegAnswer(e.target.value)}
                        placeholder="Used to verify your identity if you forget your password"
                      />
                    </div>
                  )}
                </>
              )}

              {mode === 'register' && regChallengeId && (
                <div className={styles.field}>
                  <label htmlFor="reg-email-code" className={styles.label}>
                    6-digit code from your email
                  </label>
                  <input
                    id="reg-email-code"
                    type="text"
                    required
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    className={styles.input}
                    value={regCode}
                    onChange={(e) => setRegCode(e.target.value)}
                  />
                  <button
                    type="button"
                    className={styles.linkBtn}
                    disabled={submitting}
                    onClick={() => void handleResendCode()}
                  >
                    Send a new code
                  </button>
                </div>
              )}

              {mode === 'login' && (
                <div className={styles.rowBetween}>
                  <button
                    type="button"
                    className={styles.linkBtn}
                    data-testid="forgot-password-btn"
                    onClick={enterForgotMode}
                  >
                    Forgot password?
                  </button>
                </div>
              )}

              {notice && (
                <div className={styles.notice} role="status">
                  {notice}
                </div>
              )}

              {error && (
                <div className={styles.error} role="alert">
                  {error}
                </div>
              )}

              <button type="submit" className={styles.submitBtn} disabled={submitting}>
                {submitting
                  ? 'Please wait...'
                  : mode === 'login'
                    ? 'Sign in'
                    : regChallengeId
                      ? 'Verify and create account'
                      : 'Send verification code'}
              </button>
            </form>
          </>
        ) : (
          <div className={styles.form} data-testid="forgot-password-flow">
            <div className={styles.rowBetween}>
              <h2 style={{ margin: 0, fontSize: 18, fontFamily: 'var(--font-display)' }}>
                Reset password
              </h2>
              <button
                type="button"
                className={styles.linkBtn}
                onClick={() => {
                  setMode('login');
                  setError(null);
                  setNotice(null);
                }}
              >
                Back to sign in
              </button>
            </div>

            <p className={styles.helperText}>
              {resetStep === 'identify' &&
                'Verify your identity first using a free verification method before setting a new password.'}
              {resetStep === 'verify' && 'Complete verification to unlock password reset.'}
              {resetStep === 'reset' && 'Set a new password for your Auralis account.'}
            </p>

            {resetStep === 'identify' && (
              <form className={styles.form} onSubmit={(e) => void handleInitiateReset(e)}>
                <div className={styles.field}>
                  <label htmlFor="reset-email" className={styles.label}>
                    Account email
                  </label>
                  <input
                    id="reset-email"
                    type="email"
                    required
                    className={styles.input}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                  />
                </div>

                <div className={styles.field}>
                  <span className={styles.label}>Verification method</span>
                  <div className={styles.methodRow} role="radiogroup" aria-label="Verification method">
                    {availableMethods.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        role="radio"
                        aria-checked={resetMethod === m.id}
                        className={`${styles.methodChip} ${
                          resetMethod === m.id ? styles.methodChipActive : ''
                        }`}
                        onClick={() => {
                          setResetMethod(m.id);
                          setError(null);
                        }}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {error && (
                  <div className={styles.error} role="alert">
                    {error}
                  </div>
                )}

                <button type="submit" className={styles.submitBtn} disabled={submitting}>
                  {submitting
                    ? 'Please wait...'
                    : resetMethod === 'email_otp'
                      ? 'Send verification code'
                      : resetMethod === 'security_question'
                        ? 'Continue to security question'
                        : 'Continue with recovery code'}
                </button>
              </form>
            )}

            {resetStep === 'verify' && (
              <form className={styles.form} onSubmit={(e) => void handleVerifyReset(e)}>
                {resetMethod === 'security_question' && loadedQuestion && (
                  <div className={styles.field}>
                    <span className={styles.label}>Security question</span>
                    <div className={styles.questionBox} data-testid="reset-security-question">
                      {loadedQuestion}
                    </div>
                  </div>
                )}

                <div className={styles.field}>
                  <label htmlFor="reset-proof" className={styles.label}>
                    {resetMethod === 'email_otp'
                      ? '6-digit email verification code'
                      : resetMethod === 'security_question'
                        ? 'Your answer'
                        : 'Backup recovery code'}
                  </label>
                  <input
                    id="reset-proof"
                    type="text"
                    required
                    inputMode={resetMethod === 'email_otp' ? 'numeric' : 'text'}
                    autoComplete={resetMethod === 'email_otp' ? 'one-time-code' : 'off'}
                    className={styles.input}
                    value={proof}
                    onChange={(e) => setProof(e.target.value)}
                    placeholder={
                      resetMethod === 'email_otp'
                        ? '123456'
                        : resetMethod === 'recovery_code'
                          ? 'AUR-XXXX-XXXX-XXXX-XXXX'
                          : 'Enter your answer'
                    }
                  />
                </div>

                {notice && (
                  <div className={styles.notice} role="status">
                    {notice}
                  </div>
                )}

                {error && (
                  <div className={styles.error} role="alert">
                    {error}
                  </div>
                )}

                <button type="submit" className={styles.submitBtn} disabled={submitting}>
                  {submitting ? 'Verifying...' : 'Verify identity'}
                </button>

                <button
                  type="button"
                  className={styles.linkBtn}
                  onClick={() => {
                    setResetStep('identify');
                    setError(null);
                    setNotice(null);
                  }}
                >
                  Choose another verification method
                </button>
              </form>
            )}

            {resetStep === 'reset' && (
              <form className={styles.form} onSubmit={(e) => void handleCompleteReset(e)}>
                <div className={styles.field}>
                  <label htmlFor="reset-new-password" className={styles.label}>
                    New password (minimum 8 characters)
                  </label>
                  <input
                    id="reset-new-password"
                    type="password"
                    required
                    minLength={8}
                    className={styles.input}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                </div>

                <div className={styles.field}>
                  <label htmlFor="reset-confirm-password" className={styles.label}>
                    Confirm new password
                  </label>
                  <input
                    id="reset-confirm-password"
                    type="password"
                    required
                    minLength={8}
                    className={styles.input}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                </div>

                {notice && (
                  <div className={styles.notice} role="status">
                    {notice}
                  </div>
                )}

                {error && (
                  <div className={styles.error} role="alert">
                    {error}
                  </div>
                )}

                <button type="submit" className={styles.submitBtn} disabled={submitting}>
                  {submitting ? 'Updating password...' : 'Reset password'}
                </button>
              </form>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
