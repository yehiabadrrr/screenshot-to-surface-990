// Stage 1 from end to end in a real browser at phone size, with a local stand-in for the AI. Nothing is sent
// anywhere. Needs: `npm run build`, PostgreSQL (`npm run test:db`) and Playwright with Chromium.
// Screenshots go to test-results/ (or E2E_OUT). Exit code 0 means every check passed.
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const pg = require('pg');
const { chromium } = require('playwright');
const XLSX = require('../starter/demo/xlsx.full.min.js');

const root = path.join(__dirname, '..');
const OUT = process.env.E2E_OUT || path.join(root, 'test-results');
const ADMIN = process.env.TEST_DATABASE_ADMIN_URL || 'postgres://postgres:postgres@127.0.0.1:55432/postgres';
const PORT = Number(process.env.E2E_PORT || 3100);
const BASE = `http://localhost:${PORT}`;
const PASSWORD = 'e2e-password-123';

// ---- made-up customers, with columns that must never leave the browser
const NAMES = ['سامي عبد الله', 'منى حسن', 'كريم فؤاد', 'هدى مصطفى', 'عمرو سعيد', 'نهى إبراهيم', 'طارق جلال', 'ريهام عادل'];
const LATE_DAYS = [95, 48, 20, 12, 5, 130, -10, -40];
const SECRETS = ['شارع النرجس', 'العميل بيدفع فيزا', 'CUST-77', '650'];
const day = (offset) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
const people = NAMES.map((name, i) => {
  const due = day(-LATE_DAYS[i]);
  const d = new Date(`${due}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 3);
  return { name, phone: `0100000${String(1000 + i)}`, last: d.toISOString().slice(0, 10) };
});

function customerFile() {
  const rows = [
    ['كود', 'اسم العميل', 'رقم الموبايل', 'العنوان', 'اخر صيانة', 'السعر', 'ملاحظات'],
    ...people.map((p, i) => [`CUST-77${i}`, p.name, p.phone, `شارع النرجس ${i}`, p.last, 650, 'العميل بيدفع فيزا']),
  ];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'العملاء');
  const file = path.join(OUT, 'customers.xlsx');
  fs.writeFileSync(file, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
  return file;
}

// ---- a stand-in for the Claude API: fixed, predictable behaviour, and a record of everything it was sent
const aiRequests = [];
const DAY_WORDS = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];

function standIn(body) {
  const messages = body.messages;
  const last = messages.at(-1);
  const customerText = [...messages].reverse().find((m) => m.role === 'user' && typeof m.content === 'string')?.content.split('\n').at(-1) ?? '';
  const today = /\((\d{4}-\d{2}-\d{2})\)/.exec(body.system.at(-1).text)[1];
  const tool = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `toolu_${crypto.randomUUID()}`, name, input }] });
  const say = (text) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });

  if (Array.isArray(last.content) && last.content.some((b) => b.type === 'tool_result')) {
    const result = last.content.find((b) => b.type === 'tool_result');
    const call = messages.at(-2).content.find((b) => b.type === 'tool_use' && b.id === result.tool_use_id);
    const text = typeof result.content === 'string' ? result.content : JSON.stringify(result.content);
    if (call.name === 'get_free_times') {
      const days = [...text.matchAll(/^(.+?) \((\d{4}-\d{2}-\d{2})\): .+?\((\d{2}:\d{2})\)/gm)];
      if (customerText.startsWith('تمام')) return tool('book_visit', { date: days[0][2], time: days[0][3] });
      const asked = days.find((d) => customerText.includes(DAY_WORDS[new Date(`${d[2]}T00:00:00Z`).getUTCDay()])) ?? days[0];
      return say(`ينفع. ${asked[1]} الساعة 11 الصبح ولا 5 العصر؟`);
    }
    if (call.name === 'book_visit') {
      const booked = /Booked: (.+?) \(\d{4}-\d{2}-\d{2}\) at (.+?) \(/.exec(text);
      return say(booked ? `تمام، اتحجز ${booked[1]} الساعة ${booked[2]}. نورتنا.` : 'معلش، الميعاد ده مش متاح.');
    }
    if (call.name === 'remind_later') return say('ولا يهمك، هنفكّرك بعد أسبوعين.');
    return say('هسأل زميلنا ويرد عليك.');
  }
  if (customerText.includes('بكام')) return say('الزيارة بـ 400 جنيه، والفني بيراجع الفلتر كله وهو عندك. تحب نحجز؟');
  if (customerText.includes('مش دلوقتي')) {
    const later = new Date(Date.parse(`${today}T00:00:00Z`) + 14 * 864e5).toISOString().slice(0, 10);
    return tool('remind_later', { date: later });
  }
  if (customerText.startsWith('تمام') || customerText.includes('ينفع')) return tool('get_free_times', {});
  return tool('ask_owner', { reason: 'unsure', note: 'العميل بيسأل سؤال محتاج ردكم' });
}

function startStandIn() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try {
        const body = JSON.parse(raw);
        aiRequests.push(raw);
        const reply = standIn(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: `msg_${crypto.randomUUID()}`,
            type: 'message',
            role: 'assistant',
            model: body.model,
            ...reply,
            stop_sequence: null,
            usage: { input_tokens: 1200, output_tokens: 60, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          }),
        );
      } catch (error) {
        res.writeHead(500);
        res.end(String(error));
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// ---- the app, exactly as it runs on a server
const children = [];
const logs = [];
function start(args, env) {
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  children.push(child);
  return child;
}

async function waitFor(url) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('the web app did not start');
}

function check(condition, what) {
  if (!condition) throw new Error(`CHECK FAILED: ${what}`);
  console.log(`ok   ${what}`);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const dbName = `e2e_${crypto.randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  const adminDb = new URL(ADMIN);
  adminDb.pathname = `/${dbName}`;
  const appPassword = crypto.randomBytes(12).toString('hex');
  const appDb = new URL(adminDb);
  appDb.username = 'app_web';
  appDb.password = appPassword;

  // Nothing from this machine's own AI settings reaches the app under test.
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC|CLAUDE)/.test(k)));
  const env = {
    ...clean,
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    DATABASE_URL: appDb.href,
    DATABASE_ADMIN_URL: adminDb.href,
    DB_PASSWORD: appPassword,
    MASTER_KEY: crypto.randomBytes(32).toString('base64'),
    APP_URL: BASE,
    PORT: String(PORT),
    HOSTNAME: '127.0.0.1',
    NO_PROXY: '127.0.0.1,localhost',
  };

  const standInServer = await startStandIn();
  let browser;
  try {
    execFileSync(process.execPath, ['dist/migrate.js'], { cwd: root, env, stdio: 'pipe' });
    const invite = execFileSync(process.execPath, ['dist/invite.js', 'filters'], { cwd: root, env }).toString();
    const link = /https?:\/\/\S+\/invite\/\S+/.exec(invite)[0];

    const standalone = path.join(root, '.next', 'standalone');
    fs.cpSync(path.join(root, 'public'), path.join(standalone, 'public'), { recursive: true });
    fs.cpSync(path.join(root, '.next', 'static'), path.join(standalone, '.next', 'static'), { recursive: true });
    start([path.join(standalone, 'server.js')], env);
    start(['dist/worker.js'], { ...env, ANTHROPIC_API_KEY: 'e2e-stand-in', ANTHROPIC_BASE_URL: `http://127.0.0.1:${standInServer.address().port}` });
    await waitFor(`${BASE}/login`);

    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: 'ar-EG',
      timezoneId: 'Africa/Cairo',
      acceptDownloads: true,
    });
    const page = await context.newPage();
    const sent = []; // everything the browser sends to the server
    const problems = [];
    page.on('request', (r) => sent.push({ url: r.url(), type: r.headers()['content-type'] ?? '', body: r.postData() ?? '' }));
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
    page.on('dialog', (d) => d.accept());
    const shot = async (name) => {
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.setViewportSize({ width: 390, height: Math.max(844, height) });
      await page.screenshot({ path: path.join(OUT, `${name}.png`) });
      await page.setViewportSize({ width: 390, height: 844 });
    };
    const see = (text, timeout = 15_000) => page.getByText(text, { exact: false }).first().waitFor({ timeout });

    // 1. sign up with the invitation link
    await page.goto(link);
    await page.getByLabel('اسم الشركة').fill('النور لفلاتر المياه');
    await page.getByLabel('الاسم المختصر اللي هيظهر في الرسايل').fill('النور');
    await page.getByLabel('رقم موبايلكم (أو اسم دخول)').fill('01012345678');
    await page.getByLabel('كلمة سر جديدة (8 على الأقل)').fill(PASSWORD);
    await shot('01-invite');
    await page.getByRole('button', { name: 'اعملوا الحساب' }).click();
    await page.waitForURL(`${BASE}/today`);
    await see('لسه مفيش عملاء');
    check(true, 'the invitation link creates the account');

    // 2. settings: price and an answer
    await page.goto(`${BASE}/settings`);
    await page.locator('input[name="priceLabel"]').first().fill('الزيارة');
    await page.locator('input[name="priceAmount"]').first().fill('400');
    await page.locator('textarea[name="answer"]').first().fill('غالبًا الشمع محتاج يتغير، والفني بيتأكد وهو عندكم.');
    await page.getByRole('button', { name: 'احفظوا الإعدادات' }).click();
    await see('اتحفظت.');
    await shot('02-settings');

    // 3. pasting a list and opening the messy sample file both work in the browser and send nothing
    await page.goto(`${BASE}/customers/import`);
    await page.waitForLoadState('networkidle');
    const quietFrom = sent.length;
    await page.getByText('أو الصقوا الكشف').click();
    await page.locator('textarea').fill('الاسم\tالموبايل\tاخر صيانة\nنادر سمير\t01000002001\t2026-08-01\nسلمى علي\t010-0000-2002\t1/9/2026\n');
    await page.getByRole('button', { name: 'اقروا الكشف' }).click();
    await see('نادر سمير');
    await see('سلمى علي');
    await page.getByRole('button', { name: 'امسحوا الكشف من الصفحة' }).click();
    await page.locator('input[type=file]').setInputFiles(path.join(root, 'starter', 'fixtures', 'messy.xlsx'));
    await page.locator('.hero', { hasText: '300' }).waitFor({ timeout: 20_000 });
    check(true, 'a pasted list and the messy 300-customer sample file are read');
    check(sent.slice(quietFrom).every((r) => !r.body), 'reading them sent nothing to the server');

    // 4. open the file in the browser, choose, check what will be saved, save
    await page.goto(`${BASE}/customers/import`);
    const before = sent.length;
    await page.locator('input[type=file]').setInputFiles(customerFile());
    await see('جه ميعادهم');
    await shot('03-file-opened');
    const boxes = page.getByText('حددوا الكل');
    await boxes.first().click();
    await boxes.nth(1).click();
    await page.getByRole('button', { name: /كمّلوا مع/ }).click();
    await see('ده اللي هيتحفظ بالظبط');
    await shot('04-what-is-saved');
    await page.getByRole('button', { name: /احفظوا/ }).click();
    await see('اتحفظ');
    // Privacy rules 1 and 2, checked on the wire: from choosing the file to saving, one thing was sent.
    const uploads = sent.slice(before).filter((r) => r.body);
    check(uploads.length === 1 && uploads[0].type.startsWith('text/plain'), 'the file was not uploaded: one plain request, no attachment');
    const rows = JSON.parse(uploads[0].body)[0];
    check(rows.length === people.length, 'every ticked customer was sent');
    check(rows.every((r) => Object.keys(r).sort().join() === 'date,dateIsDue,name,phone'), 'only name, mobile and date were sent');
    check(!SECRETS.some((s) => uploads[0].body.includes(s)), 'no other column of the file left the browser');

    // 4. approve the first messages
    await page.goto(`${BASE}/customers`);
    await see('ولسه ما اتبعتلهمش');
    await shot('05-approve');
    await page.getByRole('button', { name: 'موافقين، ابعتوا' }).click();
    await page.locator('.chip', { hasText: 'مستنيين رده' }).first().waitFor({ timeout: 20_000 });
    check(true, 'first messages sent by the worker (simulated)');

    // 5. play the customer
    const idOf = async (name) => {
      await page.goto(`${BASE}/simulator`);
      return page.locator('select[name=c] option', { hasText: name }).getAttribute('value');
    };
    const sami = await idOf('سامي عبد الله');
    await page.goto(`${BASE}/simulator?c=${sami}`);
    await page.getByRole('button', { name: 'بكام؟' }).click();
    await see('400 جنيه', 30_000);
    await page.getByRole('button', { name: /^تمام، / }).click();
    await see('اتحجز', 30_000);
    await shot('06-simulator-booking');
    check(true, 'the assistant answered the price and booked a visit');

    const mona = await idOf('منى حسن');
    await page.goto(`${BASE}/simulator?c=${mona}`);
    await page.getByRole('button', { name: 'إيقاف' }).click();
    await see('مش هنبعتلك تاني', 20_000);
    check(true, 'stop words are handled at once');

    const karim = await idOf('كريم فؤاد');
    await page.goto(`${BASE}/simulator?c=${karim}`);
    await page.getByRole('button', { name: '🎤 رسالة صوتية' }).click();
    await see('مش بقدر أسمع', 20_000);
    await page.locator('textarea[name=text]').fill('el maya ta3mha wa7esh awy w el shamaa lsa gdeed, da 3eib!!');
    await page.getByRole('button', { name: 'ابعتوا' }).click();
    await see('زميلنا', 30_000);
    await shot('07-simulator-question');

    const hoda = await idOf('هدى مصطفى');
    await page.goto(`${BASE}/simulator?c=${hoda}`);
    await page.getByRole('button', { name: 'مش دلوقتي' }).click();
    await see('هنفكّرك', 30_000);

    // 6. today, visits, chats
    await page.goto(`${BASE}/today`);
    await see('أسئلة مستنياكم');
    await shot('08-today');
    await page.goto(`${BASE}/visits`);
    await see('سامي عبد الله');
    await shot('09-visits');
    await page.getByRole('button', { name: 'تمت' }).first().click();
    await page.locator('.chip', { hasText: 'تمت' }).first().waitFor();
    check(true, 'a visit can be marked done');
    await page.goto(`${BASE}/chats`);
    await see('كريم فؤاد');
    await shot('10-chats');
    await page.goto(`${BASE}/chats/${karim}`);
    await page.getByPlaceholder('ردّوا بنفسكم (المساعد هيسكت)').fill('أهلًا يا كريم، هنبعتلك الفني يشوف الفلتر.');
    await page.getByRole('button', { name: 'ابعتوا' }).click();
    await see('انتم اللي بتردّوا');
    await see('هنبعتلك الفني');
    await shot('11-chat-reply');
    check(true, 'the owner can reply and the assistant steps back');

    await page.goto(`${BASE}/customers`);
    await page.locator('.chip', { hasText: 'طلب إيقاف' }).first().waitFor();
    await shot('12-customers');

    // 7. export, then delete everything
    await page.goto(`${BASE}/settings`);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'نزّلوا كل بياناتكم (Excel)' }).click(),
    ]);
    const exported = XLSX.read(fs.readFileSync(await download.path()), { type: 'buffer' });
    check(XLSX.utils.sheet_to_json(exported.Sheets['العملاء']).length === people.length, 'the export holds every customer');

    check(sent.every((r) => r.url.startsWith(BASE) || r.url.startsWith('data:') || r.url.startsWith('blob:')), 'the browser talked only to this server');

    // privacy: the AI got conversations, never a name or number; the logs hold neither
    const toAi = aiRequests.join('\n');
    check(aiRequests.length > 0, 'the stand-in AI was used');
    check(!people.some((p) => toAi.includes(p.name) || toAi.includes(p.phone) || toAi.includes(p.phone.slice(1))), 'no customer name or number reached the AI');
    const printed = logs.join('');
    check(!people.some((p) => printed.includes(p.name) || printed.includes(p.phone.slice(1))), 'no name or number in the server logs');
    check(!/بكام|هنبعتلك الفني|ta3mha/.test(printed), 'no message text in the server logs');

    await page.getByText('امسحوا كل حاجة نهائيًا').click();
    await page.getByLabel('اكتبوا كلمة «امسح»').fill('امسح');
    await page.getByLabel('كلمة السر').fill(PASSWORD);
    await page.getByRole('button', { name: 'امسحوا كل حاجة', exact: true }).click();
    await page.waitForURL(`${BASE}/deleted`);
    const db = new pg.Client({ connectionString: adminDb.href });
    await db.connect();
    const left = await db.query('SELECT (SELECT count(*) FROM companies) + (SELECT count(*) FROM customers) + (SELECT count(*) FROM messages) AS n');
    await db.end();
    check(Number(left.rows[0].n) === 0, 'delete everything leaves nothing behind');

    check(problems.length === 0, `no errors in the browser console (${problems.join(' | ').slice(0, 300)})`);
    console.log(`\nAll checks passed. Screenshots in ${OUT}`);
  } finally {
    await browser?.close();
    for (const child of children) child.kill('SIGTERM');
    standInServer.close();
    await new Promise((r) => setTimeout(r, 1000));
    fs.writeFileSync(path.join(OUT, 'server.log'), logs.join(''));
    await admin.query(`DROP DATABASE ${dbName} WITH (FORCE)`);
    await admin.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
