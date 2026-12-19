import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dbFile = process.env.DB_FILE ? path.resolve(here, process.env.DB_FILE) : path.join(here, 'data', 'golden-hour.db');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
export const db = new Database(dbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export const DEMO_PASSWORD = 'Demo@1234';
export const SAMPLE_LOCATION = { lat: 12.9516, lng: 80.2564, label: 'Sample location: ECR highway near Neelankarai, Chennai (demo)' };

const SCHEMA = `
CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
  password_hash TEXT NOT NULL, hospital_id INTEGER, phone TEXT, medical_json TEXT, emergency_contact TEXT);
CREATE TABLE hospitals (id INTEGER PRIMARY KEY, name TEXT NOT NULL, lat REAL, lng REAL, phone TEXT, trauma_level INTEGER,
  has_icu INTEGER, has_ortho INTEGER, has_neuro INTEGER, beds_sim INTEGER, service_available INTEGER);
CREATE TABLE responders (id INTEGER PRIMARY KEY, name TEXT, unit TEXT, phone TEXT, user_id INTEGER);
CREATE TABLE ambulances (id INTEGER PRIMARY KEY, code TEXT, type TEXT, status TEXT, responder_id INTEGER,
  base_lat REAL, base_lng REAL, lat REAL, lng REAL, incident_id INTEGER);
CREATE TABLE incidents (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE, client_ref TEXT UNIQUE, victim_id INTEGER,
  lat REAL, lng REAL, accuracy REAL, loc_source TEXT, loc_score INTEGER, loc_level TEXT, loc_notes TEXT,
  impact_g REAL, speed_kmh REAL, vehicle TEXT, risk_score INTEGER, risk_level TEXT, risk_factors TEXT,
  status TEXT, crash_at TEXT, created_at TEXT, completed_at TEXT, queued INTEGER DEFAULT 0,
  duplicate_of INTEGER, dup_status TEXT, dup_distance_m REAL, dup_gap_s REAL,
  hospital_id INTEGER, hospital_status TEXT, hospital_ack INTEGER DEFAULT 0,
  ambulance_id INTEGER, ambulance_status TEXT, eta_min INTEGER);
CREATE TABLE victims (id INTEGER PRIMARY KEY AUTOINCREMENT, incident_id INTEGER, label TEXT, name TEXT, age INTEGER,
  condition TEXT, triage TEXT, notes TEXT, source TEXT, created_at TEXT);
CREATE TABLE timeline (id INTEGER PRIMARY KEY AUTOINCREMENT, incident_id INTEGER, ts TEXT, type TEXT, label TEXT, actor TEXT);
CREATE INDEX idx_tl ON timeline(incident_id, ts);
`;

export function initSchema() {
  db.exec('PRAGMA foreign_keys = OFF');
  for (const t of ['timeline', 'victims', 'incidents', 'ambulances', 'responders', 'hospitals', 'users']) db.exec(`DROP TABLE IF EXISTS ${t}`);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
}

export function isEmpty() {
  const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
  return !t || db.prepare('SELECT COUNT(*) c FROM users').get().c === 0;
}

// Fictional hospitals around Chennai. Names are clearly marked as demo data.
const HOSPITALS = [
  [1, 'Bay Trauma Centre (Demo)', 12.9390, 80.2480, '+91-44-5550-0101', 1, 1, 1, 1, 6, 1],
  [2, 'Marina General Hospital (Demo)', 13.0100, 80.2650, '+91-44-5550-0102', 1, 1, 1, 1, 2, 1],
  [3, 'Southgate Multispeciality (Demo)', 12.8700, 80.2200, '+91-44-5550-0103', 2, 1, 1, 0, 4, 1],
  [4, 'Palmyra Community Hospital (Demo)', 12.9800, 80.2300, '+91-44-5550-0104', 3, 0, 1, 0, 8, 1],
  [5, 'Lakeshore Care Clinic (Demo)', 12.9000, 80.2700, '+91-44-5550-0105', 3, 0, 0, 0, 0, 0],
];
const MED = {
  victim: { bloodGroup: 'O+', allergies: 'Penicillin', conditions: 'None reported', medications: 'None', age: 27, notes: 'Wears a helmet. Fictional demo profile.' },
  victim2: { bloodGroup: 'B+', allergies: 'None', conditions: 'None reported', medications: 'None', age: 34, notes: 'Fictional demo profile.' },
};

export function seedAll() {
  initSchema();
  const hash = bcrypt.hashSync(DEMO_PASSWORD, 10);
  const tx = db.transaction(() => {
    const H = db.prepare('INSERT INTO hospitals VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    HOSPITALS.forEach((h) => H.run(...h));
    const U = db.prepare('INSERT INTO users (id,email,name,role,password_hash,hospital_id,phone,medical_json,emergency_contact) VALUES (?,?,?,?,?,?,?,?,?)');
    U.run(1, 'victim@demo.com', 'Arun Kumar (demo)', 'victim', hash, null, '+91-90000-00001', JSON.stringify(MED.victim), 'Meena Kumar (mother) +91-90000-10001');
    U.run(2, 'victim2@demo.com', 'Priya Raman (demo bystander)', 'victim', hash, null, '+91-90000-00002', JSON.stringify(MED.victim2), 'Raman S (father) +91-90000-10002');
    U.run(3, 'responder@demo.com', 'Dispatcher Kavya (demo)', 'responder', hash, null, '+91-90000-00003', null, null);
    U.run(4, 'hospital@demo.com', 'Dr. Nisha, Bay Trauma Centre (demo)', 'hospital', hash, 1, '+91-90000-00004', null, null);
    U.run(5, 'hospital2@demo.com', 'Dr. Rahul, Marina General (demo)', 'hospital', hash, 2, '+91-90000-00005', null, null);
    U.run(6, 'admin@demo.com', 'Administrator (demo)', 'admin', hash, null, '+91-90000-00006', null, null);
    const R = db.prepare('INSERT INTO responders VALUES (?,?,?,?,?)');
    R.run(1, 'Kavya S (dispatcher)', 'Control Room A', '+91-90000-00003', 3);
    R.run(2, 'Senthil M (paramedic)', 'AMB-101 crew', '+91-90000-20001', null);
    R.run(3, 'Farhana B (paramedic)', 'AMB-102 crew', '+91-90000-20002', null);
    const A = db.prepare('INSERT INTO ambulances VALUES (?,?,?,?,?,?,?,?,?,?)');
    A.run(1, 'AMB-101', 'Advanced Life Support', 'available', 2, 12.9250, 80.2450, 12.9250, 80.2450, null);
    A.run(2, 'AMB-102', 'Basic Life Support', 'available', 3, 12.9700, 80.2500, 12.9700, 80.2500, null);
    A.run(3, 'AMB-103', 'Advanced Life Support', 'available', null, 12.8900, 80.2300, 12.8900, 80.2300, null);
    seedHistory();
  });
  tx();
}

// Completed sample incidents so the Admin portal has history to show.
function seedHistory() {
  const I = db.prepare(`INSERT INTO incidents (code,client_ref,victim_id,lat,lng,accuracy,loc_source,loc_score,loc_level,loc_notes,impact_g,speed_kmh,vehicle,
    risk_score,risk_level,risk_factors,status,crash_at,created_at,completed_at,hospital_id,hospital_status,hospital_ack,ambulance_id,ambulance_status,eta_min)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const T = db.prepare('INSERT INTO timeline (incident_id,ts,type,label,actor) VALUES (?,?,?,?,?)');
  const samples = [
    [2, 13.0050, 80.2600, 8, 9.1, 54, 'high', 82, 1, 2, 7],
    [3, 12.8800, 80.2250, 15, 6.0, 40, 'moderate', 55, 3, 3, 10],
    [4, 12.9900, 80.2350, 20, 4.2, 30, 'low', 34, 4, 1, 9],
  ];
  samples.forEach(([day, lat, lng, acc, g, spd, lvl, score, hosp, amb, eta], i) => {
    const t0 = Date.now() - day * 86400000 - i * 3600000;
    const at = (m) => new Date(t0 + m * 60000).toISOString();
    const id = I.run(`GH-HIST-${i + 1}`, `hist-${i}`, 1, lat, lng, acc, 'gps', 85, 'high', '[]', g, spd, 'two_wheeler', score, lvl,
      '["Historical sample"]', 'completed', at(0), at(0.5), at(26 + i * 4), hosp, 'accepted', 1, amb, 'arrived', eta).lastInsertRowid;
    [[0, 'crash_detected', 'Crash detected'], [0.25, 'verified', 'Verified: no response'], [0.4, 'alert_generated', 'Emergency alert generated'],
      [0.5, 'alert_received', 'Alert received by control room'], [1.5 + i, 'acknowledged', 'Acknowledged by responder'],
      [3, 'hospital_notified', 'Hospital notified'], [4.5, 'hospital_accepted', 'Hospital accepted'],
      [6, 'ambulance_assigned', 'Ambulance assigned'], [7, 'dispatched', 'Ambulance dispatched'], [8, 'en_route', 'Ambulance en route'],
      [14 + i * 3, 'arrived', 'Ambulance arrived at scene'], [26 + i * 4, 'completed', 'Incident completed']]
      .forEach(([m, type, label]) => T.run(id, at(m), type, label, 'sample history'));
    db.prepare('INSERT INTO victims (incident_id,label,name,age,condition,triage,notes,source,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, 'Victim 1', 'Sample rider', 27, 'Conscious', 'yellow', 'Historical sample', 'seed', at(0));
  });
}

export function ensureSeeded() { if (isEmpty()) seedAll(); }
