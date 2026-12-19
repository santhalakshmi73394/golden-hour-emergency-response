// Pure helper logic: distance, preliminary risk, location confidence, hospital matching.
export function km(lat1, lng1, lat2, lng2) {
  const t = (x) => (x * Math.PI) / 180;
  const dLat = t(lat2 - lat1), dLng = t(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(t(lat1)) * Math.cos(t(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

// Preliminary EVENT risk from sensor data. This is NOT a medical assessment.
export function riskFrom({ impactG = 0, speedKmh = 0, vehicle = 'two_wheeler', noResponse = false }) {
  const factors = [];
  let s = impactG * 5.5;
  factors.push(`Impact ${impactG} g`);
  s += speedKmh * 0.45;
  factors.push(`Speed before impact ${Math.round(speedKmh)} km/h`);
  if (vehicle === 'two_wheeler') { s += 12; factors.push('Two-wheeler: rider has little protection'); }
  if (noResponse) { s += 12; factors.push('No response to the verification prompt'); }
  const score = Math.round(Math.min(100, s));
  const level = score >= 70 ? 'high' : score >= 40 ? 'moderate' : 'low';
  return { score, level, factors };
}

// How much should responders trust the reported position?
export function locConfidence({ accuracy = 999, source = 'gps', fixAgeSec = 0 }) {
  let score = 100;
  const notes = [];
  if (accuracy <= 10) notes.push(`Accuracy ±${Math.round(accuracy)} m (excellent)`);
  else if (accuracy <= 25) { score -= 10; notes.push(`Accuracy ±${Math.round(accuracy)} m (good)`); }
  else if (accuracy <= 50) { score -= 25; notes.push(`Accuracy ±${Math.round(accuracy)} m (fair)`); }
  else if (accuracy <= 100) { score -= 45; notes.push(`Accuracy ±${Math.round(accuracy)} m (poor)`); }
  else { score -= 65; notes.push(`Accuracy ±${Math.round(accuracy)} m (very poor)`); }
  if (fixAgeSec > 30) { score -= 10; notes.push(`Fix is ${Math.round(fixAgeSec)} s old`); }
  if (source === 'sample') notes.push('Sample demo location, not a real GPS fix');
  score = Math.max(5, score);
  const level = score >= 75 ? 'high' : score >= 50 ? 'medium' : 'low';
  return { score, level, notes, simulated: source === 'sample' };
}

// Rank hospitals for an incident: distance + capability fit + configured availability.
export function matchHospitals(inc, hospitals) {
  const need = inc.risk_level;
  return hospitals
    .map((h) => {
      const dist = km(inc.lat, inc.lng, h.lat, h.lng);
      const reasons = [];
      let fit = true;
      if (need === 'high') {
        if (h.trauma_level > 2) { fit = false; reasons.push(`Trauma level ${h.trauma_level}; high-risk cases need level 1-2`); }
        if (!h.has_icu) { fit = false; reasons.push('No ICU configured'); }
        if (fit) reasons.push('Level 1-2 trauma care with ICU');
      } else if (need === 'moderate') {
        if (h.trauma_level > 3) { fit = false; reasons.push('Trauma capability too low'); }
        else reasons.push(`Trauma level ${h.trauma_level}${h.has_ortho ? ', orthopaedics available' : ''}`);
      } else reasons.push('Any capable hospital is suitable');
      if (!h.service_available) reasons.push('Emergency service switched off by hospital');
      if (h.beds_sim <= 0) reasons.push('No emergency beds configured');
      let score = 100 - dist * 2.2 + (fit ? 30 : -30) + (h.beds_sim > 0 ? 5 : -15) + (h.service_available ? 0 : -100);
      if (need === 'high' && h.has_neuro) score += 4;
      return {
        id: h.id, name: h.name, lat: h.lat, lng: h.lng, phone: h.phone,
        distanceKm: Math.round(dist * 10) / 10,
        etaMin: Math.max(2, Math.round((dist / 40) * 60)),
        traumaLevel: h.trauma_level, icu: !!h.has_icu, ortho: !!h.has_ortho, neuro: !!h.has_neuro,
        beds: h.beds_sim, serviceAvailable: !!h.service_available,
        suitable: fit && !!h.service_available && h.beds_sim > 0,
        reasons, score: Math.round(score),
        availabilityNote: 'Simulated: configured by hospital staff, not a live feed',
      };
    })
    .sort((a, b) => b.score - a.score);
}
