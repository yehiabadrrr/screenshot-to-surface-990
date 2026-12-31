import { LockIcon, Logo } from '../../../components/ui';
import { lookupInvite } from '../../../data/auth';
import { industryOf } from '../../../lib/industries';
import { InviteForm } from './InviteForm';

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invite = await lookupInvite(token);
  if (!invite) {
    return (
      <main className="gate">
        <h1>الرابط مش شغال</h1>
        <p>رابط الدعوة خلص أو اتستخدم قبل كده. اطلبوا رابط جديد.</p>
        <a href="/login">عندكم حساب؟ ادخلوا من هنا</a>
      </main>
    );
  }
  const industry = industryOf(invite.industry);
  return (
    <main className="gate">
      <div className="row">
        <Logo path={industry.icon} size={44} />
        <h1>أهلًا بيكم</h1>
      </div>
      <p className="soft">اعملوا حساب شركتكم مرة واحدة. بعدها افتحوا كشف العملاء وشوفوا مين فات ميعاده.</p>
      <InviteForm token={token} />
      <div className="card lock">
        <LockIcon />
        <p>
          <strong>كشف العملاء بيتقري على جهازكم.</strong>{' '}
          <span className="soft">من الكشف بنحفظ بس الاسم والموبايل وميعاد الصيانة، للعملاء اللي تختاروهم، ومتشفّرين.</span>
        </p>
      </div>
    </main>
  );
}
