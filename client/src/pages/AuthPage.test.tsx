// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { AuthPage } from './AuthPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('AuthPage Forgot Password flow', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    vi.restoreAllMocks();
  });

  it('requires identity verification before showing the new-password form and completes reset', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/readyz') {
        return new Response(JSON.stringify({ status: 'ok', dbMode: 'primary' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/auth/password-reset/capabilities') {
        return new Response(
          JSON.stringify({
            emailOtpEnabled: true,
            methods: ['email_otp', 'security_question', 'recovery_code'],
            presetQuestions: ['In what city or town did you grow up?'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/auth/password-reset/initiate') {
        const body = JSON.parse(String(init?.body || '{}')) as { method?: string };
        if (body.method === 'security_question') {
          return new Response(
            JSON.stringify({
              ok: true,
              method: 'security_question',
              question: 'In what city or town did you grow up?',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
      }
      if (url === '/api/auth/password-reset/verify') {
        const body = JSON.parse(String(init?.body || '{}')) as { proof?: string };
        if (body.proof === 'wrong') {
          return new Response(
            JSON.stringify({ error: 'Verification failed. Check your email and answer.' }),
            { status: 401, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            verified: true,
            method: 'security_question',
            resetToken: 'a'.repeat(64),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/auth/password-reset/complete') {
        return new Response(
          JSON.stringify({ ok: true, recoveryCodeConsumed: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ error: 'Unexpected call' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(
        <AuthProvider>
          <AuthPage />
        </AuthProvider>,
      );
    });

    const forgotBtn = host.querySelector('[data-testid="forgot-password-btn"]') as HTMLButtonElement;
    expect(forgotBtn).toBeTruthy();

    await act(async () => {
      forgotBtn.click();
    });

    expect(host.querySelector('[data-testid="forgot-password-flow"]')).toBeTruthy();
    // New-password field must NOT be rendered before verification succeeds
    expect(host.querySelector('#reset-new-password')).toBeNull();

    // Select Security question method
    const secRadio = Array.from(host.querySelectorAll('[role="radio"]')).find((el) =>
      el.textContent?.includes('Security question'),
    ) as HTMLButtonElement;
    expect(secRadio).toBeTruthy();

    await act(async () => {
      secRadio.click();
    });

    const emailInput = host.querySelector('#reset-email') as HTMLInputElement;
    await act(async () => {
      setInputValue(emailInput, 'listener@example.com');
    });

    const initForm = host.querySelector('form') as HTMLFormElement;
    await act(async () => {
      initForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(host.querySelector('[data-testid="reset-security-question"]')?.textContent).toContain(
      'In what city or town did you grow up?',
    );
    expect(host.querySelector('#reset-new-password')).toBeNull();

    // Wrong answer stays on verify step and displays error
    const proofInput = host.querySelector('#reset-proof') as HTMLInputElement;
    await act(async () => {
      setInputValue(proofInput, 'wrong');
    });
    await act(async () => {
      (host?.querySelector('form') as HTMLFormElement).dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });

    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/verification failed/i);
    expect(host.querySelector('#reset-new-password')).toBeNull();

    // Correct answer unlocks Step 3 (new password)
    await act(async () => {
      setInputValue(proofInput, 'Kochi');
    });
    await act(async () => {
      (host?.querySelector('form') as HTMLFormElement).dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });

    const newPwInput = host.querySelector('#reset-new-password') as HTMLInputElement;
    const confirmPwInput = host.querySelector('#reset-confirm-password') as HTMLInputElement;
    expect(newPwInput).toBeTruthy();
    expect(confirmPwInput).toBeTruthy();

    await act(async () => {
      setInputValue(newPwInput, 'NewPassword123!');
      setInputValue(confirmPwInput, 'NewPassword123!');
    });
    await act(async () => {
      (host?.querySelector('form') as HTMLFormElement).dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });

    // Returns to login form with confirmation notice
    expect(host.querySelector('[data-testid="forgot-password-flow"]')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toMatch(/password updated/i);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/password-reset/complete',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('creates an account only after the emailed code is entered', async () => {
    const calls: { url: string; body: Record<string, string> }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.body) calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, string> });
      const json = url.endsWith('/email-code') ? { ok: true, challengeId: 'ch1' } : { error: 'Invalid verification code.' };
      return new Response(JSON.stringify(json), {
        status: url.endsWith('/email-code') ? 200 : 401,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    const el = host;
    root = createRoot(el);
    await act(async () => {
      root?.render(
        <AuthProvider>
          <AuthPage />
        </AuthProvider>,
      );
    });
    const submit = () =>
      act(async () => {
        el.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
    const fill = (id: string, value: string) =>
      act(async () => setInputValue(el.querySelector(`#${id}`) as HTMLInputElement, value));

    await act(async () => (el.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement).click());
    await fill('auth-username', 'listener');
    await fill('auth-email', 'me@example.com');
    await fill('auth-password', 'GoodPassword1');
    await fill('reg-security-answer', 'Kochi');
    await submit();
    expect(calls).toEqual([{ url: '/api/auth/register/email-code', body: { email: 'me@example.com' } }]);

    await fill('reg-email-code', '123456');
    await submit();
    expect(calls[1]).toMatchObject({
      url: '/api/auth/register',
      body: { emailCode: '123456', emailChallengeId: 'ch1', securityAnswer: 'Kochi' },
    });
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Invalid verification code');

    // A different address needs its own code
    await fill('auth-email', 'other@example.com');
    expect(el.querySelector('#reg-email-code')).toBeNull();
  });
});
