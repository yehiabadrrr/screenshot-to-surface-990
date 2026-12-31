# Plan

Four stages. Each one ends with all tests green, a walk through the app in a phone-size browser, a commit,
and a short note to the founder about what to try.

## 1. Works end to end in the simulator

- Database with per-company encryption and row-level security; tests that try to cross companies.
- Company invite link (created by a command until the admin screen exists), owner login.
- Import in the browser (starter engine), choose customers, see exactly what will be saved, save.
- Owner approves the first message; the worker sends it in test mode.
- AI chat (claude-haiku-5-5) with server-checked tools; stop words handled by code; phone numbers masked.
- Simulator that uses the same inbound code path the WhatsApp webhook will use.
- Today, customers, chats, visits, settings (export, delete) screens, Arabic and phone first.
- 30+ test conversations (offline with a scripted model; live against the real model with an API key).

## 2. Runs by itself

- Worker sending rules: 10:00–20:00 Cairo, closed day, spacing, 200 customers a month, one follow-up after
  3 days, then wait for the next cycle; reminders ("remind me later"); automatic mode. None of these rules is
  enforced in stage 1, where nothing can leave the server.
- Founder's admin screen: invite a company with a one-time link and choose its industry; counts only
  (customers, messages, booked visits against the first-month guarantee of 5, message and AI cost); set the
  paid-until date; pause.
- When the paid-until date passes: warn the owner, then stop sending. Never delete their data for late
  payment. Payments are collected by hand: no online payment.

## 3. Real WhatsApp

- Before building: give the founder a short list of questions for an Egyptian data-protection lawyer: the
  licence, hosting location, sending messages to Meta and to the AI abroad, consent, and whether maintenance
  reminders count as marketing.
- Cloud API connection per company, Arabic templates for submission, webhooks with signature checks,
  delivery statuses, coexistence answer, one real test to the founder's own phone (with their yes).

## 4. Live server

- HTTPS, encrypted daily backups, a restore actually tested, one-page running guide. Keep running costs low:
  one server; hosting inside Egypt may be required.
