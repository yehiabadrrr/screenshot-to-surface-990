# Maintenance follow-up (no product name yet)

Finds the customers who are overdue for service, messages them on WhatsApp, answers in Egyptian Arabic, and
books the visit.

**Where it stands: stage 1.** Everything works in a simulator. Nothing is connected to WhatsApp, so no message
can leave your computer. See `PLAN.md` for the next stages.

## Run it on your computer (Windows)

1. Install **Docker Desktop** from <https://www.docker.com/products/docker-desktop/> (restart if it asks).
   Open it and wait until it says it is running.
2. On GitHub, open the branch with this code, press the green **Code** button, then **Download ZIP**.
   Right-click the downloaded file and choose **Extract All**.
3. Open the extracted folder, then the `maintenance-saas` folder inside it. Click the address bar at the top,
   type `cmd`, press Enter. A black window opens in that folder.
4. Type this and press Enter. The first time takes several minutes. Leave the window open.

   ```
   docker compose up --build
   ```

5. Open a second black window the same way (step 3), and type:

   ```
   docker compose run --rm invite
   ```

   It prints a link. Open it in your browser and create the company account.
6. To see it the way it looks on a phone: press **F12**, then **Ctrl+Shift+M**.

**To stop:** press **Ctrl+C** in the first window. **To start again:** `docker compose up`. Your data stays.
**To erase everything**, including the encryption key: `docker compose down -v`.

## Turn on the AI

Without a key the app runs, but the assistant can't answer: it tells the customer a colleague will reply and
leaves the question for you.

1. Go to <https://platform.claude.com>, create an account, add a little credit (this costs money), and create an
   API key.
2. In the black window: `copy .env.example .env`, then `notepad .env`.
3. Paste the key after `ANTHROPIC_API_KEY=`, save, close Notepad.
4. Stop the app (Ctrl+C) and start it again with `docker compose up`.

## What to try

| Screen | Do this |
| --- | --- |
| الإعدادات (Settings) | Put your visit price, then **احفظوا الإعدادات**. Nothing is sent before you save this once. |
| العملاء (Customers) | **افتحوا كشف**, then the sample `starter/fixtures/messy.xlsx` (made-up people). Tick a few, **كمّلوا**, check the three columns, **احفظوا**. |
| العملاء | **موافقين، ابعتوا** sends the first message, in the simulator only. |
| The orange bar, **جرّبوا كأنكم العميل** | Choose a customer and play them. With the AI key: ask the price, book, change the day, write in Franco. With or without it: send «إيقاف» or a voice note. |
| النهارده (Today) | Questions waiting for you, today's visits, how many are overdue. |
| المحادثات (Chats) | Answer a customer yourself (the assistant goes quiet), then hand the chat back. |
| الزيارات (Visits) | Mark a visit done, moved, cancelled or no-show. |
| الإعدادات | Download everything as Excel, or delete everything. |

## Not in this stage

- Real WhatsApp (stage 3).
- Automatic mode, the follow-up message, sending hours, the 200-customers-a-month limit, your admin screen and
  the paid-until date (stage 2).
- A public web address, HTTPS and backups (stage 4). Until then the app answers on this computer only.

## For a developer

```sh
npm ci
npm run test:db     # a throwaway PostgreSQL in Docker, on port 55432
npm test            # the starter engine, privacy, booking and conversation tests
npm run typecheck

npm i --no-save playwright && npx playwright install chromium
npm run build && npm run e2e    # the whole flow in a phone-size browser, with a stand-in for the AI

npm run test:ai-live            # the test conversations against the real model; needs ANTHROPIC_API_KEY
docker stop maintenance-test-db
```

A new industry is one entry in `src/lib/industries.ts`. The rules every change must follow are in `CLAUDE.md`.
