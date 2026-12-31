import { Submit } from '../../../components/Submit';
import { LockIcon } from '../../../components/ui';
import { getCompany } from '../../../data/companies';
import { withCompany } from '../../../lib/db';
import { industryOf } from '../../../lib/industries';
import { requireSession } from '../../../lib/session';
import { STOP_LINE } from '../../../lib/templates';
import { logout } from './actions';
import { DeleteEverything, ExportButton } from './DataTools';
import { SettingsForm } from './SettingsForm';

export default async function SettingsPage() {
  const { companyId } = await requireSession();
  const company = await withCompany(companyId, (tx) => getCompany(tx, companyId));
  const industry = industryOf(company.industry);
  return (
    <>
      <h2>الإعدادات</h2>

      <section className="card">
        <h3>واتساب</h3>
        <p>
          <span className="chip amber">وضع التجربة</span> واتساب لسه مش متوصل، ومفيش أي رسالة بتتبعت لأي حد.
        </p>
        <label className="check">
          <input type="checkbox" disabled />
          <span>
            التشغيل التلقائي: يبعت لكل عميل لما ييجي ميعاده
            <br />
            <span className="soft small">لسه ما اتعملش، وهيتضاف قبل التشغيل الحقيقي.</span>
          </span>
        </label>
      </section>

      <SettingsForm
        name={company.name}
        shortName={company.shortName}
        settings={company.settings}
        priceLabel={industry.priceLabel}
        priceExample={industry.priceExample}
        stopLine={STOP_LINE}
      />

      <section className="card">
        <h3>بياناتكم</h3>
        <div className="lock">
          <LockIcon />
          <p className="small">
            كشف العملاء بيتقري على جهازكم. منه بنحفظ الاسم والموبايل وميعاد الصيانة بس، للعملاء اللي اخترتوهم، ومعاهم المحادثات والزيارات. الأسماء
            والأرقام والرسايل متشفّرة، ومفيش عند فريقنا شاشة بتعرضها. ولما العميل يرد، نص المحادثة بيروح للذكاء الاصطناعي علشان يرد عليه، من غير
            ما نبعت اسمه أو رقمه كبيانات، والأرقام اللي جوه الرسايل بتتخفي.
          </p>
        </div>
        <ExportButton />
        <DeleteEverything />
      </section>

      <form action={logout}>
        <Submit className="quiet wide">تسجيل الخروج</Submit>
      </form>
    </>
  );
}
