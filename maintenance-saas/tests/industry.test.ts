// One system, many industries: an invented industry is added with a settings entry and nothing else.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { stableSystem } from '../src/ai/prompt';
import { getCompany, saveProfile, saveSettings } from '../src/data/companies';
import { importCustomers, listCustomers } from '../src/data/customers';
import { listThread } from '../src/data/messages';
import { setVisitStatus } from '../src/data/visits';
import { cipherFor, withCompany } from '../src/lib/db';
import { handleInbound } from '../src/lib/inbound';
import { INDUSTRIES, industryOf } from '../src/lib/industries';
import { sendFirstMessages } from '../src/lib/outreach';
import { newCompany } from './helpers';
import { drain, ScriptedModel } from './conversations/harness';
import { SAT, TODAY } from './conversations/scenarios';

describe('an invented industry', () => {
  it('works from its settings entry alone, from the first message to the next due date', async () => {
    INDUSTRIES.aquarium = {
      label: 'أحواض سمك',
      icon: 'M10 20h36v24H10z',
      service: 'تنضيف حوض السمك',
      late: 'فات ميعاد تنضيف الحوض',
      about: 'an aquarium cleaning company. A visit cleans the tank and changes part of the water.',
      cycleMonths: 2,
      priceLabel: 'تنضيف الحوض',
      priceExample: 250,
      firstMessage: 'أهلًا {الاسم}، معاك {الشركة}. تنضيف الحوض ميعاده جه من {المدة}. نعدّي {اليوم}؟',
      followUp: 'أهلًا {الاسم}، معاك {الشركة}. لسه تنضيف الحوض مستني.',
      priceReply: 'التنضيف بـ {السعر} جنيه.',
      questions: ['المية بتعكر ليه؟'],
    };
    try {
      const { companyId } = await newCompany('aquarium');
      await withCompany(companyId, async (tx) => {
        await saveProfile(tx, companyId, { name: 'أكوا كلين', shortName: 'أكوا' });
        const company = await getCompany(tx, companyId);
        expect(company.settings).toMatchObject({ cycleMonths: 2, answers: [{ q: 'المية بتعكر ليه؟', a: '' }] });
        await saveSettings(tx, companyId, { ...company.settings, prices: [{ label: 'تنضيف الحوض', amount: 250 }] });
      });
      await importCustomers(companyId, [{ name: 'منى', phone: '01212121212', date: '2026-10-01', dateIsDue: false }], TODAY);
      await sendFirstMessages(companyId, TODAY);
      await drain({ model: null });
      await handleInbound(companyId, { from: '201212121212', providerId: 'a1', type: 'text', text: 'تمام السبت 11' }, 0);
      const model = new ScriptedModel([
        { tool: 'book_visit', input: { date: SAT, time: '11:00' } },
        { text: 'تمام، اتحجز السبت 9 يناير الساعة 11 الصبح. التنضيف بـ 250 جنيه.' },
      ]);
      await drain({ model });
      expect(model.unused).toBe(0);
      expect((model.requests[0]!.system as { text: string }[])[0]!.text).toContain('aquarium cleaning company');

      await withCompany(companyId, async (tx) => {
        const cipher = await cipherFor(tx, companyId);
        const [customer] = await listCustomers(tx, cipher, companyId);
        const texts = (await listThread(tx, cipher, companyId, customer!.id)).map((m) => m.text);
        expect(texts[0]).toContain('تنضيف الحوض ميعاده جه من');
        expect(texts.at(-1)).toContain('250 جنيه');
        await setVisitStatus(tx, await getCompany(tx, companyId), customer!.visit!.id, 'done', SAT);
        const [after] = await listCustomers(tx, cipher, companyId);
        expect(after!.dueDate).toBe('2027-03-09');
      });
      expect(stableSystem(await withCompany(companyId, (tx) => getCompany(tx, companyId)))).toContain(industryOf('aquarium').service);
    } finally {
      delete INDUSTRIES.aquarium;
    }
  });

  it('nothing in the code branches on the industry', () => {
    const root = fileURLToPath(new URL('../src', import.meta.url));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const file = path.join(dir, name);
        if (statSync(file).isDirectory()) walk(file);
        else if (/\.(ts|tsx)$/.test(name)) files.push(file);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(10);
    const branch = /industry(Id)?\s*[!=]==?|[!=]==?\s*['"](filters|ac|pest)['"]|case\s+['"](filters|ac|pest)['"]/;
    const code = (file: string) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    expect(files.filter((f) => branch.test(code(f))).map((f) => path.relative(root, f))).toEqual([]);
  });
});
