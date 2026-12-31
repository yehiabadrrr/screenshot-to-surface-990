import { redirect } from 'next/navigation';
import { productName } from '../../lib/config';
import { currentSession } from '../../lib/session';
import { LoginForm } from './LoginForm';

export default async function LoginPage() {
  if (await currentSession()) redirect('/today');
  return (
    <main className="gate">
      <h1>{productName()}</h1>
      <p className="soft">ادخلوا على حساب شركتكم.</p>
      <LoginForm />
      <p className="small soft">ملكوش حساب؟ الحساب بيتعمل برابط دعوة بنبعتهولكم.</p>
    </main>
  );
}
