# Golden-Hour: Beyond Accident Detection
**Detect. Verify. Locate. Coordinate. Respond.**
Hackathon prototype: crash verification and emergency coordination for Indian roads. Four portals (Victim, Responder, Hospital, Admin) plus a presenter Demo Control Panel.
All people, hospitals and ambulances are **fictional demo data**.

## Run it (Windows, VS Code)
Needs **Node.js 20 or newer** (https://nodejs.org, LTS). No paid APIs or accounts.

1. Extract the ZIP, then in VS Code: File > Open Folder > `golden-hour`.
2. Open a terminal (Ctrl+`) and run:
```
npm install
npm run dev
```
3. Open **http://localhost:5173** (the API runs on port 4000; the database is created and seeded automatically on first start).

Other commands: `npm run seed` (reset database), `npm test` (44 API checks), `npm start` (build + serve everything from port 4000).
If port 4000 or 5173 is busy, set `PORT` in a `.env` file (see `.env.example`).

## Demo accounts (password for all: `Demo@1234`)
| Role | Email |
|---|---|
| Victim | victim@demo.com (second reporter: victim2@demo.com) |
| Responder | responder@demo.com |
| Hospital (Bay Trauma Centre) | hospital@demo.com |
| Hospital (Marina General) | hospital2@demo.com |
| Admin | admin@demo.com |

Presenter panel: **http://localhost:5173/demo** (no login; disabled if `DEMO_MODE=false`).

## 5-minute demo script
Set up four browser windows: (A) Victim on a phone-sized window, (B) Responder, (C) Hospital, (D) `/demo`. Click **RESET DEMO** first. In the Victim window choose "Sample highway location" for a reliable map.

1. **0:00 Pitch.** "Most crash systems stop at detection. Golden-Hour verifies, locates and coordinates the whole response."
2. **0:30 Detect.** Victim window: tap **SIMULATE CRASH**. Point out the impact reading (g-force, speed drop) and the sensor trace.
3. **1:00 Verify.** The 15 s countdown, voice and vibration run. Show **I AM OK** (cancel, then simulate again). Then tap "skip countdown" to escalate.
4. **1:30 Offline.** Before escalating, tap **Simulate offline**. The alert is stored on the phone (IndexedDB, "Pending delivery"). Tap **Restore online**: it retries and delivers automatically.
5. **2:00 Responder.** The incident appears instantly (Socket.IO): map, event risk with reasons, location confidence, golden-hour ring. Click **Acknowledge**.
6. **2:30 Duplicate.** In `/demo` click **Generate duplicate report**. Responder sees "Possible duplicate" and chooses **Merge** after reviewing.
7. **3:00 Multi-victim.** Victims tab: add a pillion rider (yellow triage).
8. **3:20 Hospital match.** Hospitals tab: ranked by distance, trauma level and configured availability (labelled simulated). **Notify** Bay Trauma Centre.
9. **3:50 Hospital portal.** Window C (hospital@demo.com): see the incoming case, **Acknowledge**, **Accept**. Medical profile unlocks only now.
10. **4:20 Ambulance.** Ambulance tab: **Assign**, then Dispatched, En route, Arrived. Every window updates live.
11. **4:45 Timeline + first aid.** Timeline tab shows crash detected to arrived. Show the First-aid tab. Close with **Complete incident**, then the Admin portal charts.

Presenter shortcut: every step above has a button in `/demo`.

## Implemented
Crash simulation with sensor reading, countdown with I AM OK, voice, vibration and beeps; GPS capture with accuracy and sample fallback; location confidence engine; preliminary event-risk engine with explanations; alert packets with unique incident ID; IndexedDB offline queue with idempotent retry; live responder dashboard (Leaflet and OpenStreetMap); duplicate detection (within 300 m and 10 min) with human review; multi-victim triage; hospital matching and pre-arrival notification; hospital acknowledge, accept, reject and readiness editing; ambulance assign and status tracking; first-aid assistant; unified incident timeline; role-based login (JWT, bcrypt) and role-based medical data; admin charts; demo control panel with reset.

## Simulated (not real)
Crash sensor readings; the sample location; hospital bed and service availability (configured values, not a live feed); ambulances, their positions and ETAs; the emergency operator and the 112/108 integration; SMS or call to contacts. No real emergency service is ever contacted.

## Known limitations
- The UI was **built and compiled but not clicked through in a real browser** in the build environment. The backend has 44 passing automated checks (`npm test`) covering login, roles, alert, idempotent retry, Socket.IO, duplicates, multi-victim, matching, hospital flow, ambulance flow, timeline and reset. Please do one full run-through before presenting.
- Map tiles need internet (OpenStreetMap). Everything else works offline on localhost.
- Voice, vibration and GPS depend on the browser; vibration is unsupported on most desktops. GPS needs HTTPS or localhost.
- Real crash detection from phone motion sensors is not implemented; it is simulated.
- First-aid text follows common published guidance but has **not** been clinically reviewed.
- Demo key and JWT secret are demo defaults; change them for anything beyond a demo.
- Single-server SQLite; not built for production scale.
