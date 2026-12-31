'use client';
import { useActionState } from 'react';
import { Submit } from '../../components/Submit';
import { login } from './actions';

export function LoginForm() {
  const [state, action] = useActionState(login, null);
  return (
    <form action={action} className="card">
      <label>
        رقم الموبايل أو اسم الدخول
        <input name="username" autoComplete="username" required defaultValue={state?.username} dir="auto" />
      </label>
      <label>
        كلمة السر
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      {state && (
        <p className="warn" role="alert">
          {state.error}
        </p>
      )}
      <Submit className="go wide">ادخلوا</Submit>
    </form>
  );
}
