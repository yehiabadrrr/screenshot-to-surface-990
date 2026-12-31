# Plan

Four stages. Each one ends with all tests green, a walk through the app in a phone-size browser, a commit,
and a short note to the founder about what to try. The founder changed the order on 31 December 2026: the live
server now comes before real WhatsApp, because WhatsApp webhooks need a public HTTPS address.

## 1. Works end to end in the simulator (built)

- Database with per-company encryption and row-level security; tests that try to cross companies.
- Company invite link (created by a command until the admin screen exists), owner login.
- Import in the browser (starter engine), choose customers, see exactly what will be saved, save.
- Owner approves the first message; the worker sends it in test mode.
- AI chat (claude-haiku-5-5) with server-checked tools; stop words handled by code; phone numbers masked.
- Simulator that uses the same inbound code path the WhatsApp webhook will use.
- Today, customers, chats, visits, settings (export, delete) screens, Arabic and phone first.
- 30+ test conversations (offline with a scripted model; live against the real model with an API key).

## 2. Runs by itself

Before building it: help the founder add a Claude API key safely, run the live conversations, and show them the
actual Arabic replies so they can judge them.

- Worker sending rules: 10:00–20:00 Cairo, closed day, spacing, 200 customers a month, one follow-up after
  3 days, then wait for the next cycle; reminders ("remind me later"); automatic mode. None of these rules is
  enforced in stage 1, where nothing can leave the server.
- Founder's admin screen: invite a company with a one-time link and choose its industry; counts only
  (customers, messages, booked visits against the first-month guarantee of 5, message and AI cost); set the
  paid-until date; pause.
- When the paid-until date passes: warn the owner, then stop sending. Never delete their data for late
  payment. Payments are collected by hand: no online payment.
- Next cycle: a customer who never replies or never books must not stay "messaged" or "replied" for ever.
  After the follow-up goes unanswered, or a visit is cancelled or missed and not rebooked, move them to the
  next cycle so they are contacted again. Never for people who asked to stop.
- Write each message's text at the moment of sending, not when it is queued: with sending hours and limits it
  may go out days later, and it must not offer a day that has passed.
- Spread the offered days to match the free places (8 visits a day by default) instead of offering a whole
  batch the same day.
- Forgotten password: the founder creates a one-time reset link from the admin screen, which still shows no
  customer data.
- Tests for each of the last four.

## 3. Live server

- Before building: give the founder a short list of questions for an Egyptian data-protection lawyer: the
  licence, hosting location, sending messages to Meta and to the AI abroad, consent, and whether maintenance
  reminders count as marketing.
- HTTPS, encrypted daily backups, a restore actually tested, one-page running guide. Keep running costs low:
  one server; hosting inside Egypt may be required.

## 4. Real WhatsApp

- Comes after the live server: Meta's webhooks need its public HTTPS address.
- Cloud API connection per company, Arabic templates for submission, webhooks with signature checks,
  delivery statuses, coexistence answer, one real test to the founder's own phone (with their yes).
