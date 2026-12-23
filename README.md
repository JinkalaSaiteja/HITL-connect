# HITL Connect

Employee attendance with a 100 m geofence, face verification and HR/CEO approvals.
Node.js + MySQL. Works in the browser on phones and computers.

## 1. Install (about 15 minutes)

You need **Node.js 20+** (nodejs.org) and **MySQL 8** (dev.mysql.com/downloads).

1. In MySQL (Workbench or command line) create a login for the app:

       CREATE USER 'hitl'@'localhost' IDENTIFIED BY 'Choose-a-strong-password';
       CREATE USER 'hitl'@'127.0.0.1' IDENTIFIED BY 'Choose-a-strong-password';
       GRANT ALL ON hitl_connect.* TO 'hitl'@'localhost';
       GRANT ALL ON hitl_connect.* TO 'hitl'@'127.0.0.1';

2. In the project folder, copy `.env.example` to `.env` and set `DB_USER=hitl` and `DB_PASSWORD=...`
3. Run:

       npm install
       npm run setup     # creates tables, then asks for the HR and CEO email and password
       npm run seed      # optional: 10 demo employees (note the password it prints)
       npm start

4. Open http://localhost:3000

## 2. First day checklist (HR)

1. Menu > **Company setup** > Offices > **Set on map**: click your office building. Radius is 100 m.
   *Do this first. The starting location is only a placeholder.*
2. Check shift timing (default 09:30-18:30, 15 min grace), weekly offs, leave quotas and holidays.
3. Menu > **Employees** > **Register employee**. A temporary password is shown once.
4. With the employee present, press **Face** to register their face.
   Or they can do it under *My profile and face*, and HR or the CEO approves it.
5. Remove demo employees by editing them and setting status to *Inactive*.

## 3. Using it on phones (HTTPS is required)

Browsers allow camera and GPS only on `https://` (or on `localhost`). Put the app on a server with a
domain name and run Caddy in front of it, which gets the certificate automatically. `Caddyfile`:

    attendance.yourcompany.com {
        reverse_proxy 127.0.0.1:3000
    }

Then in `.env` set `NODE_ENV=production`, `TRUST_PROXY=true`, `APP_URL=https://attendance.yourcompany.com`,
and restart. Keep the app running with a process manager such as `pm2 start src/server.js --name hitl`.
On the phone, use "Add to Home screen" to get an app icon.

## 4. Email reports

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` in `.env`
(Gmail: `smtp.gmail.com`, port 587, an *App password*). Then the app sends:

| Email | When | To |
|---|---|---|
| Daily attendance report + CSV | 7:30 PM on working days | HR, CEO, extra recipients |
| Monthly report + CSV | 1st of the month, 8 AM | HR, CEO, extra recipients |
| Approval needed | On every new request | HR and CEO |
| Request approved / rejected | On decision | Employee |
| Check-out reminder | 8 PM | Anyone who has not checked out |
| Welcome, password reset, announcements | As they happen | Employee |

Without SMTP the app still works; unsent mail is listed under *Security logs*.

## 5. Who can do what

| | Employee | HR (admin) | CEO (manager) |
|---|:-:|:-:|:-:|
| Check in / out, leave, requests, expenses, payslip | yes | yes | yes |
| Approve requests (never their own) | | yes | yes |
| Overview, reports, audit log | | yes | yes |
| Register and edit employees, company setup | | yes | view only |

*Company setup > Policies* chooses whether one approval (HR or CEO) or both are needed.

## 6. Security

Built in: bcrypt password hashing, strong password rules, temporary passwords that must be changed,
lockout after 5 wrong attempts, rate limits, 30-minute idle sign-out, HttpOnly/SameSite cookies,
CSRF tokens, strict Content Security Policy, parameterised SQL, server-side geofence and face match,
AES-256-GCM encrypted face templates (no photos), one face per person, audit log.

**Limits to know before relying on it**
- A browser cannot detect a fake-GPS app. A determined user can spoof location.
- The face template and head-turn check are computed on the employee's device. They stop casual
  buddy-punching and printed photos, but not a technical user who tampers with the app, or a good video.
  For high assurance add a certified liveness service or an office kiosk.
- Face data is personal data (India's DPDP Act, GDPR). Get written consent and offer an alternative
  (attendance correction requests) to anyone who declines.
- Back up the database **and** `FACE_KEY`. Without the key, faces must be registered again.

## 7. Scope

Payslips are attendance-based estimates (no tax/PF/ESI). Shifts must start and end on the same day
(no night shifts). Approved leave is counted against the calendar year.

## Tests

Grant the app user rights on `hitl_connect_test` as in step 1, then run `npm test`.
The test database is created and deleted automatically.

## Android APK

The branded Android app is a WebView wrapper for the running HITL server.
The signed release APK is published at:

https://github.com/JinkalaSaiteja/HITL-connect/releases/latest

```bash
npm run android:apk
```

Before installing on a phone, enable **Install unknown apps** for the source used to transfer the APK.
For Play Store distribution, replace the debug signing with a release keystore and set up a production APK/AAB.

## Container deployment

Build and run the server with Docker:

```bash
docker build -t hitl-connect .
docker run --env-file .env -p 3000:3000 hitl-connect
```

The container requires a reachable MySQL 8 server and the same `FACE_KEY` used by the original database.

## Permanent Docker deployment

The repository includes `docker-compose.yml`, `Caddyfile`, and `scripts/bootstrap-oracle.sh` for an
Oracle Cloud VM with persistent MySQL storage and automatic HTTPS. Set `APP_DOMAIN`, `DB_PASSWORD`,
`MYSQL_ROOT_PASSWORD`, `FACE_KEY`, and the HR/CEO setup values in `.env`, then run:

```bash
docker compose up -d --build
docker compose logs -f
```
