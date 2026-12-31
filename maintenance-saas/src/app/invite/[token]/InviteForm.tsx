'use client';
import { useActionState } from 'react';
import { Submit } from '../../../components/Submit';
import { signUp } from './actions';

export function InviteForm({ token }: { token: string }) {
  const [state, action] = useActionState(signUp.bind(null, token), null);
  return (
    <form action={action} className="card">
      <label>
        اسم الشركة
        <input name="companyName" required maxLength={80} defaultValue={state?.values.companyName} placeholder="زي ما العملاء يعرفوه" />
      </label>
      <label>
        الاسم المختصر اللي هيظهر في الرسايل
        <input name="shortName" required maxLength={40} defaultValue={state?.values.shortName} placeholder="كلمة أو اتنين" />
      </label>
      <label>
        رقم موبايلكم (أو اسم دخول)
        <input name="username" required maxLength={60} autoComplete="username" defaultValue={state?.values.username} dir="auto" />
      </label>
      <label>
        كلمة سر جديدة (8 على الأقل)
        <input name="password" type="password" required minLength={8} autoComplete="new-password" />
      </label>
      {state && (
        <p className="warn" role="alert">
          {state.error}
        </p>
      )}
      <Submit className="go wide">اعملوا الحساب</Submit>
    </form>
  );
}
