import express from 'express';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { db, seedAll, SAMPLE_LOCATION, DEMO_PASSWORD } from './db.js';
import { km, riskFrom, locConfidence, matchHospitals } from './logic.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg, status = 400) => { throw new HttpError(status, msg); };
const now = () => new Date().toISOString();
const EVENT_LABELS = {
  crash_detected: 'Crash detected by phone sensors',
  verified: 'Crash verified (no response to prompt / operator escalation)',
  alert_generated: 'Emergency alert generated',
  offline_queued: 'No network: alert stored on device (pending delivery)',
};

export function createApp(io) {
  const app = express();
  const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
  const DEMO_KEY = process.env.DEMO_KEY || 'golden-demo';
  const DEMO_ON = process.env.DEMO_MODE !== 'false';
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));
  const wrap = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next);

  // ---------- auth ----------
  const auth = (...roles) => (req, res, next) => {
    if (DEMO_ON && req.headers['x-demo-key'] === DEMO_KEY) { req.user = { id: 0, role: 'demo', name: 'Demo Control Panel', demo: true }; return next(); }
    const h = req.headers.authorization || '';
    if (!h.startsWith('Bearer ')) return res.status(401).json({ error: 'Please sign in first.' });
    try {
      const p = jwt.verify(h.slice(7), SECRET);
      const u = db.prepare('SELECT id,email,name,role,hospital_id,phone FROM users WHERE id=?').get(p.id);
      if (!u) return res.status(401).json({ error: 'Session is no longer valid. Sign in again.' });
      if (roles.length && !roles.includes(u.role)) return res.status(403).json({ error: `The ${u.role} portal cannot do this.` });
      req.user = u; next();
    } catch { res.status(401).json({ error: 'Session expired. Sign in again.' }); }
  };
  const demoOnly = (req, res, next) => (DEMO_ON ? next() : res.status(403).json({ error: 'Demo mode is disabled.' }));

  app.post('/api/auth/login', wrap((req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) bad('Enter your email and password.');
    const u = db.prepare('SELECT * FROM users WHERE email=?').get(String(email).trim().toLowerCase());
    if (!u || !bcrypt.compareSync(String(password), u.password_hash)) bad('Email or password is incorrect.', 401);
    const token = jwt.sign({ id: u.id, role: u.role }, SECRET, { expiresIn: '12h' });
    res.json({ token, user: publicUser(u) });
  }));
  const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, hospitalId: u.hospital_id, victimId: u.role === 'victim' ? vid(u.id) : null });
  const vid = (id) => `VIC-${String(id).padStart(4, '0')}`;

  app.get('/api/me', auth(), wrap((req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    if (!u) bad('Not found', 404);
    const out = publicUser(u);
    if (u.role === 'victim') { out.medical = JSON.parse(u.medical_json || '{}'); out.emergencyContact = u.emergency_contact; out.phone = u.phone; }
    res.json(out);
  }));

  // ---------- shaping ----------
  const ev = (incidentId, type, label, actor, ts = now()) =>
    db.prepare('INSERT INTO timeline (incident_id,ts,type,label,actor) VALUES (?,?,?,?,?)').run(incidentId, ts, type, label, actor);
  const emit = (type, incidentId, extra = {}) => io.emit('refresh', { type, incidentId, ...extra });
  const who = (u) => (u.demo ? 'Demo operator' : u.name);

  function medicalFor(user, inc) {
    const v = db.prepare('SELECT medical_json,emergency_contact,phone FROM users WHERE id=?').get(inc.victim_id);
    if (!v) return { access: 'none' };
    const data = { ...JSON.parse(v.medical_json || '{}'), emergencyContact: v.emergency_contact, phone: v.phone };
    if (user.role === 'victim') return inc.victim_id === user.id ? { access: 'full', data } : { access: 'none' };
    if (user.role === 'responder') return { access: 'full', data };
    if (user.role === 'hospital') return inc.hospital_id === user.hospital_id && inc.hospital_status === 'accepted'
      ? { access: 'full', data } : { access: 'locked', reason: 'Medical profile is shared after your hospital accepts the request.' };
    return { access: 'restricted', reason: 'Medical data is not visible to this role.' };
  }

  function shape(inc, user, detail = false) {
    const hosp = inc.hospital_id ? db.prepare('SELECT id,name,lat,lng,phone FROM hospitals WHERE id=?').get(inc.hospital_id) : null;
    const amb = inc.ambulance_id ? db.prepare('SELECT id,code,type,lat,lng,status FROM ambulances WHERE id=?').get(inc.ambulance_id) : null;
    const reporter = db.prepare('SELECT name FROM users WHERE id=?').get(inc.victim_id);
    const out = {
      id: inc.id, code: inc.code, victimId: vid(inc.victim_id), reporter: user.role === 'admin' ? 'Hidden' : reporter?.name,
      lat: inc.lat, lng: inc.lng, accuracy: inc.accuracy, locSource: inc.loc_source,
      location: { score: inc.loc_score, level: inc.loc_level, notes: JSON.parse(inc.loc_notes || '[]'), simulated: inc.loc_source === 'sample' },
      impactG: inc.impact_g, speedKmh: inc.speed_kmh, vehicle: inc.vehicle,
      risk: { score: inc.risk_score, level: inc.risk_level, factors: JSON.parse(inc.risk_factors || '[]') },
      status: inc.status, crashAt: inc.crash_at, createdAt: inc.created_at, completedAt: inc.completed_at, deliveredFromQueue: !!inc.queued,
      duplicateOf: inc.duplicate_of, dupStatus: inc.dup_status, dupDistanceM: inc.dup_distance_m, dupGapS: inc.dup_gap_s,
      hospital: hosp, hospitalStatus: inc.hospital_status, hospitalAck: !!inc.hospital_ack,
      ambulance: amb, ambulanceStatus: inc.ambulance_status, etaMin: inc.eta_min,
      victimCount: db.prepare('SELECT COUNT(*) c FROM victims WHERE incident_id=?').get(inc.id).c,
      medical: medicalFor(user, inc),
    };
    if (detail) {
      out.victims = db.prepare('SELECT * FROM victims WHERE incident_id=? ORDER BY id').all(inc.id);
      out.timeline = db.prepare('SELECT ts,type,label,actor FROM timeline WHERE incident_id=? ORDER BY ts,id').all(inc.id);
      out.pendingDuplicates = db.prepare("SELECT id FROM incidents WHERE duplicate_of=? AND dup_status='pending'").all(inc.id)
        .map((d) => shape(db.prepare('SELECT * FROM incidents WHERE id=?').get(d.id), user));
      if (user.role !== 'victim' && user.role !== 'hospital') out.hospitalMatches = matchHospitals(inc, db.prepare('SELECT * FROM hospitals').all());
    }
    return out;
  }
  const getInc = (id) => db.prepare('SELECT * FROM incidents WHERE id=?').get(id) || bad('Incident not found.', 404);
  function visible(inc, user) {
    if (user.role === 'victim') return inc.victim_id === user.id;
    if (user.role === 'hospital') return inc.hospital_id === user.hospital_id && !!inc.hospital_status;
    return true;
  }
  const seeIncident = (req) => { const inc = getInc(req.params.id); if (!visible(inc, req.user)) bad('You do not have access to this incident.', 403); return inc; };

  // ---------- incident creation (alert packets) ----------
  function createIncident(b, victimUserId, actor) {
    const lat = Number(b.lat), lng = Number(b.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) bad('Alert needs valid GPS coordinates.');
    if (b.clientRef) {
      const ex = db.prepare('SELECT id,code FROM incidents WHERE client_ref=?').get(String(b.clientRef));
      if (ex) return { id: ex.id, code: ex.code, already: true };
    }
    const events = Array.isArray(b.events) ? b.events.filter((e) => EVENT_LABELS[e?.type]) : [];
    const crashEv = events.find((e) => e.type === 'crash_detected');
    const crashAt = crashEv && !isNaN(Date.parse(crashEv.ts)) ? new Date(crashEv.ts).toISOString() : now();
    const risk = riskFrom({ impactG: Number(b.impactG) || 0, speedKmh: Number(b.speedKmh) || 0, vehicle: b.vehicle || 'two_wheeler', noResponse: b.countdownResult === 'expired' });
    const loc = locConfidence({ accuracy: Number(b.accuracy) || 999, source: b.locSource === 'sample' ? 'sample' : 'gps', fixAgeSec: Number(b.fixAgeSec) || 0 });

    // duplicate detection: close in space AND time to an open incident
    let dup = null;
    const open = db.prepare("SELECT * FROM incidents WHERE duplicate_of IS NULL AND status NOT IN ('completed','merged')").all();
    for (const o of open) {
      const d = km(lat, lng, o.lat, o.lng) * 1000, gap = Math.abs(Date.parse(crashAt) - Date.parse(o.crash_at)) / 1000;
      if (d <= 300 && gap <= 600 && (!dup || d < dup.d)) dup = { o, d, gap };
    }
    const r = db.prepare(`INSERT INTO incidents (client_ref,victim_id,lat,lng,accuracy,loc_source,loc_score,loc_level,loc_notes,impact_g,speed_kmh,vehicle,
      risk_score,risk_level,risk_factors,status,crash_at,created_at,queued,duplicate_of,dup_status,dup_distance_m,dup_gap_s)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      b.clientRef ? String(b.clientRef) : null, victimUserId, lat, lng, Number(b.accuracy) || null, b.locSource === 'sample' ? 'sample' : 'gps',
      loc.score, loc.level, JSON.stringify(loc.notes), Number(b.impactG) || 0, Number(b.speedKmh) || 0, b.vehicle || 'two_wheeler',
      risk.score, risk.level, JSON.stringify(risk.factors), dup ? 'possible_duplicate' : 'alert_received', crashAt, now(), b.deliveredFromQueue ? 1 : 0,
      dup ? dup.o.id : null, dup ? 'pending' : null, dup ? Math.round(dup.d) : null, dup ? Math.round(dup.gap) : null);
    const id = Number(r.lastInsertRowid);
    const code = `GH-${2600 + id}`;
    db.prepare('UPDATE incidents SET code=? WHERE id=?').run(code, id);
    events.forEach((e) => ev(id, e.type, EVENT_LABELS[e.type], 'Victim phone', isNaN(Date.parse(e.ts)) ? now() : new Date(e.ts).toISOString()));
    ev(id, 'alert_received', b.deliveredFromQueue ? 'Alert received after offline retry' : 'Alert received by control room', 'Server');
    const u = db.prepare('SELECT name,medical_json FROM users WHERE id=?').get(victimUserId);
    const med = JSON.parse(u?.medical_json || '{}');
    db.prepare('INSERT INTO victims (incident_id,label,name,age,condition,triage,notes,source,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, 'Victim 1', u?.name || 'Unknown', med.age || null, 'Unknown (no response to prompt)', 'red', 'Primary alert sender', 'alert', now());
    if (dup) {
      ev(id, 'duplicate_flagged', `Possible duplicate of ${dup.o.code} (${Math.round(dup.d)} m apart, ${Math.round(dup.gap)} s apart)`, 'Server');
      ev(dup.o.id, 'duplicate_flagged', `Possible duplicate report ${code} (${Math.round(dup.d)} m, ${Math.round(dup.gap)} s): review before merging`, 'Server');
      emit('duplicate', dup.o.id);
    }
    emit('incident_new', id, { code, duplicate: !!dup });
    return { id, code, risk, location: loc, duplicateOf: dup ? dup.o.code : null };
  }

  app.post('/api/incidents', auth('victim', 'demo'), wrap((req, res) => {
    const uid = req.user.role === 'victim' ? req.user.id : Number(req.body.victimId) || 1;
    const out = createIncident(req.body || {}, uid, who(req.user));
    res.status(out.already ? 200 : 201).json(out);
  }));

  app.get('/api/incidents/mine', auth('victim'), wrap((req, res) => {
    const rows = db.prepare('SELECT * FROM incidents WHERE victim_id=? ORDER BY id DESC LIMIT 5').all(req.user.id);
    res.json(rows.map((r) => shape(r, req.user, true)));
  }));
  app.get('/api/incidents', auth('responder', 'hospital', 'admin', 'demo'), wrap((req, res) => {
    const rows = db.prepare('SELECT * FROM incidents ORDER BY id DESC LIMIT 100').all().filter((r) => visible(r, req.user));
    res.json(rows.map((r) => shape(r, req.user)));
  }));
  app.get('/api/incidents/:id', auth('responder', 'hospital', 'admin', 'demo', 'victim'), wrap((req, res) => res.json(shape(seeIncident(req), req.user, true))));

  // ---------- responder actions ----------
  const OPEN = ['alert_received', 'acknowledged', 'possible_duplicate'];
  app.post('/api/incidents/:id/acknowledge', auth('responder', 'demo'), wrap((req, res) => {
    const inc = getInc(req.params.id);
    if (inc.status === 'completed' || inc.status === 'merged') bad('This incident is already closed.');
    if (inc.status !== 'alert_received') bad('Only a newly received alert can be acknowledged.');
    db.prepare("UPDATE incidents SET status='acknowledged' WHERE id=?").run(inc.id);
    ev(inc.id, 'acknowledged', 'Alert acknowledged by responder', who(req.user));
    emit('acknowledged', inc.id); res.json({ ok: true });
  }));

  app.post('/api/incidents/:id/victims', auth('responder', 'demo'), wrap((req, res) => {
    const inc = getInc(req.params.id);
    if (['completed', 'merged'].includes(inc.status)) bad('Cannot add victims to a closed incident.');
    const b = req.body || {};
    const n = db.prepare('SELECT COUNT(*) c FROM victims WHERE incident_id=?').get(inc.id).c + 1;
    const triage = ['red', 'yellow', 'green', 'black'].includes(b.triage) ? b.triage : 'yellow';
    const age = Number(b.age); 
    db.prepare('INSERT INTO victims (incident_id,label,name,age,condition,triage,notes,source,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(inc.id, `Victim ${n}`, String(b.name || 'Unidentified').slice(0, 80), Number.isFinite(age) && age > 0 ? age : null,
        String(b.condition || 'Unknown').slice(0, 80), triage, String(b.notes || '').slice(0, 300), 'responder', now());
    ev(inc.id, 'victim_added', `Victim ${n} added (${triage} triage)`, who(req.user));
    emit('victim_added', inc.id); res.status(201).json({ ok: true, label: `Victim ${n}` });
  }));

  app.post('/api/incidents/:id/duplicate-review', auth('responder', 'demo'), wrap((req, res) => {
    const parent = getInc(req.params.id);
    const dup = getInc(req.body?.duplicateId);
    if (dup.duplicate_of !== parent.id || dup.dup_status !== 'pending') bad('That report is not awaiting review for this incident.');
    if (req.body.action === 'merge') {
      db.prepare("UPDATE incidents SET status='merged', dup_status='merged' WHERE id=?").run(dup.id);
      const rep = db.prepare('SELECT name FROM users WHERE id=?').get(dup.victim_id);
      const n = db.prepare('SELECT COUNT(*) c FROM victims WHERE incident_id=?').get(parent.id).c + 1;
      db.prepare('INSERT INTO victims (incident_id,label,name,age,condition,triage,notes,source,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(parent.id, `Victim ${n}`, `${rep?.name || 'Reporter'}`, null, 'Reported via duplicate alert', 'yellow', `Merged from ${dup.code}`, 'merge', now());
      ev(parent.id, 'duplicate_merged', `${dup.code} merged into this incident (reporter added as Victim ${n})`, who(req.user));
      ev(dup.id, 'duplicate_merged', `Merged into ${parent.code}`, who(req.user));
    } else if (req.body.action === 'separate') {
      db.prepare("UPDATE incidents SET status='alert_received', dup_status='separate' WHERE id=?").run(dup.id);
      ev(dup.id, 'duplicate_dismissed', 'Reviewed: kept as a separate incident', who(req.user));
      ev(parent.id, 'duplicate_dismissed', `${dup.code} reviewed and kept separate`, who(req.user));
    } else bad('Action must be "merge" or "separate".');
    emit('duplicate_review', parent.id); res.json({ ok: true });
  }));

  app.get('/api/hospitals', auth('responder', 'hospital', 'admin', 'demo'), wrap((req, res) => res.json(db.prepare('SELECT * FROM hospitals').all())));
  app.patch('/api/hospitals/me', auth('hospital'), wrap((req, res) => {
    const b = req.body || {}, id = req.user.hospital_id;
    const f = (v) => (v ? 1 : 0);
    if (b.beds_sim !== undefined) db.prepare('UPDATE hospitals SET beds_sim=? WHERE id=?').run(Math.max(0, Math.min(99, Number(b.beds_sim) || 0)), id);
    for (const k of ['service_available', 'has_icu', 'has_ortho', 'has_neuro']) if (b[k] !== undefined) db.prepare(`UPDATE hospitals SET ${k}=? WHERE id=?`).run(f(b[k]), id);
    emit('hospital_config', null); res.json(db.prepare('SELECT * FROM hospitals WHERE id=?').get(id));
  }));

  app.post('/api/incidents/:id/notify-hospital', auth('responder', 'demo'), wrap((req, res) => {
    const inc = getInc(req.params.id);
    if (['completed', 'merged'].includes(inc.status)) bad('This incident is closed.');
    const h = db.prepare('SELECT * FROM hospitals WHERE id=?').get(req.body?.hospitalId) || bad('Choose a hospital.', 404);
    if (!h.service_available) bad(`${h.name} has switched emergency service off.`);
    db.prepare("UPDATE incidents SET hospital_id=?, hospital_status='notified', hospital_ack=0 WHERE id=?").run(h.id, inc.id);
    ev(inc.id, 'hospital_notified', `Pre-arrival notification sent to ${h.name}`, who(req.user));
    emit('hospital_notified', inc.id, { hospitalId: h.id }); res.json({ ok: true });
  }));

  app.post('/api/incidents/:id/hospital-response', auth('hospital', 'demo'), wrap((req, res) => {
    const inc = getInc(req.params.id);
    const hid = req.user.role === 'hospital' ? req.user.hospital_id : inc.hospital_id;
    if (!inc.hospital_id || inc.hospital_id !== hid) bad('This incident was not sent to your hospital.', 403);
    const h = db.prepare('SELECT name FROM hospitals WHERE id=?').get(hid);
    const a = req.body?.action;
    if (a === 'acknowledge') {
      if (inc.hospital_ack) bad('Already acknowledged.');
      db.prepare('UPDATE incidents SET hospital_ack=1 WHERE id=?').run(inc.id);
      ev(inc.id, 'hospital_acknowledged', `${h.name} acknowledged the notification`, who(req.user));
    } else if (a === 'accept' || a === 'reject') {
      if (inc.hospital_status !== 'notified') bad('This request has already been answered.');
      db.prepare('UPDATE incidents SET hospital_status=? WHERE id=?').run(a === 'accept' ? 'accepted' : 'rejected', inc.id);
      ev(inc.id, a === 'accept' ? 'hospital_accepted' : 'hospital_rejected', `${h.name} ${a === 'accept' ? 'accepted' : 'rejected'} the request${a === 'reject' ? ' (responder should choose another hospital)' : ''}`, who(req.user));
    } else bad('Action must be acknowledge, accept or reject.');
    emit('hospital_response', inc.id, { hospitalId: hid }); res.json({ ok: true });
  }));

  // ---------- ambulances ----------
  app.get('/api/ambulances', auth('responder', 'admin', 'demo'), wrap((req, res) =>
    res.json(db.prepare('SELECT a.*, r.name crew, i.code incident_code FROM ambulances a LEFT JOIN responders r ON r.id=a.responder_id LEFT JOIN incidents i ON i.id=a.incident_id').all())));

  app.post('/api/incidents/:id/ambulance', auth('responder', 'demo'), wrap((req, res) => {
    const inc = getInc(req.params.id);
    if (['completed', 'merged'].includes(inc.status)) bad('This incident is closed.');
    if (inc.ambulance_id) bad('An ambulance is already assigned to this incident.');
    const a = db.prepare('SELECT * FROM ambulances WHERE id=?').get(req.body?.ambulanceId) || bad('Choose an ambulance.', 404);
    if (a.status !== 'available') bad(`${a.code} is not available.`);
    const eta = Math.max(3, Math.round((km(a.base_lat, a.base_lng, inc.lat, inc.lng) / 35) * 60));
    db.prepare("UPDATE ambulances SET status='busy', incident_id=? WHERE id=?").run(inc.id, a.id);
    db.prepare("UPDATE incidents SET ambulance_id=?, ambulance_status='assigned', status='ambulance_assigned', eta_min=? WHERE id=?").run(a.id, eta, inc.id);
    ev(inc.id, 'ambulance_assigned', `${a.code} assigned (estimated ${eta} min to scene)`, who(req.user));
    emit('ambulance', inc.id); res.json({ ok: true, etaMin: eta });
  }));

  const STEPS = { assigned: 'dispatched', dispatched: 'en_route', en_route: 'arrived' };
  const STEP_LABEL = { dispatched: 'Ambulance dispatched', en_route: 'Ambulance en route', arrived: 'Ambulance arrived at scene' };
  app.post('/api/incidents/:id/ambulance-status', auth('responder', 'demo'), wrap((req, res) => {
    const inc = getInc(req.params.id);
    if (!inc.ambulance_id) bad('Assign an ambulance first.');
    const want = req.body?.status;
    if (STEPS[inc.ambulance_status] !== want) bad(`Next step must be "${STEPS[inc.ambulance_status] || 'none (already arrived)'}".`);
    const a = db.prepare('SELECT * FROM ambulances WHERE id=?').get(inc.ambulance_id);
    const mix = want === 'en_route' ? 0.5 : want === 'arrived' ? 1 : 0;
    db.prepare('UPDATE ambulances SET lat=?, lng=? WHERE id=?').run(a.base_lat + (inc.lat - a.base_lat) * mix, a.base_lng + (inc.lng - a.base_lng) * mix, a.id);
    db.prepare('UPDATE incidents SET ambulance_status=?, status=? WHERE id=?').run(want, want, inc.id);
    ev(inc.id, want, `${STEP_LABEL[want]} (${a.code})`, who(req.user));
    emit('ambulance', inc.id); res.json({ ok: true });
  }));

  app.post('/api/incidents/:id/complete', auth('responder', 'demo'), wrap((req, res) => {
    const inc = getInc(req.params.id);
    if (['completed', 'merged'].includes(inc.status)) bad('Already closed.');
    db.prepare("UPDATE incidents SET status='completed', completed_at=? WHERE id=?").run(now(), inc.id);
    if (inc.ambulance_id) db.prepare("UPDATE ambulances SET status='available', incident_id=NULL, lat=base_lat, lng=base_lng WHERE id=?").run(inc.ambulance_id);
    ev(inc.id, 'completed', 'Incident completed and closed', who(req.user));
    emit('completed', inc.id); res.json({ ok: true });
  }));

  // ---------- admin ----------
  app.get('/api/admin/overview', auth('admin', 'demo'), wrap((req, res) => {
    const inc = db.prepare("SELECT * FROM incidents WHERE status!='merged'").all();
    const by = (k) => inc.reduce((m, i) => ((m[i[k]] = (m[i[k]] || 0) + 1), m), {});
    const resp = db.prepare(`SELECT i.code, (julianday(a.ts)-julianday(r.ts))*1440 AS mins FROM incidents i
      JOIN timeline r ON r.incident_id=i.id AND r.type='alert_received' JOIN timeline a ON a.incident_id=i.id AND a.type='arrived' ORDER BY i.id`).all();
    res.json({
      totals: { incidents: inc.length, active: inc.filter((i) => i.status !== 'completed').length, victims: db.prepare('SELECT COUNT(*) c FROM victims').get().c,
        ambulancesAvailable: db.prepare("SELECT COUNT(*) c FROM ambulances WHERE status='available'").get().c, ambulances: db.prepare('SELECT COUNT(*) c FROM ambulances').get().c },
      byRisk: by('risk_level'), byStatus: by('status'),
      responseTimes: resp.map((r) => ({ code: r.code, mins: Math.round(r.mins * 10) / 10 })),
      users: db.prepare('SELECT id,email,name,role,hospital_id FROM users').all(),
      hospitals: db.prepare('SELECT * FROM hospitals').all(),
      recent: db.prepare('SELECT t.ts,t.label,t.actor,i.code FROM timeline t JOIN incidents i ON i.id=t.incident_id ORDER BY t.id DESC LIMIT 12').all(),
    });
  }));

  // ---------- demo control ----------
  const currentIncident = () => db.prepare("SELECT * FROM incidents WHERE status NOT IN ('merged') AND (dup_status IS NULL OR dup_status!='pending') ORDER BY id DESC LIMIT 1").get();
  const victimSockets = () => [...(io.sockets.adapter.rooms.get('victim') || [])].length;

  app.get('/api/demo/state', demoOnly, auth('admin'), wrap((req, res) => {
    const cur = currentIncident();
    const full = cur && cur.status !== 'completed' ? cur : null;
    const shaped = full ? shape(full, req.user, true) : null;
    const hosp = shaped?.hospitalMatches?.find((m) => m.suitable) || shaped?.hospitalMatches?.[0];
    res.json({
      incident: shaped, victimDeviceConnected: victimSockets() > 0,
      suggestedHospitalId: hosp?.id || null, suggestedHospital: hosp?.name || null,
      availableAmbulanceId: db.prepare("SELECT id,code FROM ambulances WHERE status='available' ORDER BY id LIMIT 1").get() || null,
      sample: SAMPLE_LOCATION, password: DEMO_PASSWORD,
    });
  }));

  app.post('/api/demo/reset', demoOnly, auth('admin'), wrap((req, res) => { seedAll(); io.emit('reset'); io.emit('refresh', { type: 'reset' }); res.json({ ok: true }); }));

  app.post('/api/demo/cmd', demoOnly, auth('admin'), wrap((req, res) => {
    const { cmd, value } = req.body || {};
    if (!['crash', 'cancel', 'alert', 'offline'].includes(cmd)) bad('Unknown command.');
    const connected = victimSockets() > 0;
    if (connected) { io.to('victim').emit('demo:cmd', { cmd, value }); return res.json({ ok: true, via: 'victim-device' }); }
    if (cmd === 'alert') {   // no phone open: generate the alert on the server from the sample location
      const t = Date.now();
      const out = createIncident({ lat: SAMPLE_LOCATION.lat, lng: SAMPLE_LOCATION.lng, accuracy: 12, locSource: 'sample', impactG: 9.4, speedKmh: 58, vehicle: 'two_wheeler',
        countdownResult: 'expired', clientRef: `srv-${t}`, events: [{ type: 'crash_detected', ts: new Date(t - 15000).toISOString() }, { type: 'verified', ts: new Date(t - 500).toISOString() }, { type: 'alert_generated', ts: new Date(t - 300).toISOString() }] }, 1, 'Demo operator');
      return res.json({ ok: true, via: 'server', ...out });
    }
    bad('No victim device is connected. Open the Victim portal in another tab or on a phone and sign in as victim@demo.com.', 409);
  }));

  app.post('/api/demo/duplicate', demoOnly, auth('admin'), wrap((req, res) => {
    const cur = currentIncident();
    if (!cur || cur.status === 'completed') bad('Generate a first alert before creating a duplicate.', 409);
    const t = Date.now();
    const out = createIncident({ lat: cur.lat + 0.0004, lng: cur.lng + 0.0003, accuracy: 30, locSource: 'sample', impactG: 8.1, speedKmh: 40, vehicle: 'car',
      countdownResult: 'skipped', clientRef: `dup-${t}`, events: [{ type: 'crash_detected', ts: new Date(t - 40000).toISOString() }, { type: 'verified', ts: new Date(t - 1000).toISOString() }, { type: 'alert_generated', ts: new Date(t - 800).toISOString() }] }, 2, 'Demo operator');
    res.status(201).json(out);
  }));

  app.post('/api/demo/add-victim', demoOnly, auth('admin'), wrap((req, res) => {
    const cur = currentIncident();
    if (!cur || cur.status === 'completed') bad('No active incident.', 409);
    const n = db.prepare('SELECT COUNT(*) c FROM victims WHERE incident_id=?').get(cur.id).c + 1;
    const pool = [['Passenger (pillion rider)', 24, 'Conscious, leg pain', 'yellow'], ['Pedestrian', 41, 'Unconscious, breathing', 'red'], ['Cyclist', 16, 'Conscious, minor cuts', 'green']];
    const p = pool[(n - 2) % pool.length];
    db.prepare('INSERT INTO victims (incident_id,label,name,age,condition,triage,notes,source,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(cur.id, `Victim ${n}`, p[0], p[1], p[2], p[3], 'Added from demo panel', 'demo', now());
    ev(cur.id, 'victim_added', `Victim ${n} added (${p[3]} triage)`, 'Demo operator');
    emit('victim_added', cur.id); res.status(201).json({ ok: true });
  }));

  // ---------- errors ----------
  app.use('/api', (req, res) => res.status(404).json({ error: 'Unknown API route.' }));
  app.use((err, req, res, next) => { // eslint-disable-line
    if (!(err instanceof HttpError)) console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong on the server.' });
  });
  return app;
}
