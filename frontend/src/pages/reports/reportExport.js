// Download a report as a PDF (vector, A4) or an Excel workbook. Both libraries are loaded only when used.
import { d } from './reportDoc.js';

const BRAND = [37, 99, 235];
const NAVY = [11, 22, 38];
const NAVY2 = [27, 58, 102];
const INK = [15, 23, 42];
const SOFT = [51, 65, 85];
const MUTED = [100, 116, 139];
const LINE = [226, 232, 240];
const PANEL = [248, 250, 252];
const TONE = { ok: [21, 128, 61], warn: [180, 83, 9], bad: [185, 28, 28], muted: [100, 116, 139] };
const DOT = { ok: [22, 163, 74], warn: [217, 119, 6], bad: [220, 38, 38], muted: [148, 163, 184] };
const ROW_FILL = { bad: [254, 242, 242], warn: [255, 251, 235], ok: [240, 253, 244] };
const HEALTH_C = { GREEN: [52, 211, 153], AMBER: [251, 191, 36], RED: [248, 113, 113] };

// Helvetica in jsPDF only covers WinAnsi: swap the few characters it cannot draw.
const SAFE = { '₹': 'INR ', '→': '->', '←': '<-', '≥': '>=', '≤': '<=', '…': '...', '’': "'", '‘': "'", '“': '"', '”': '"', ' ': ' ', ' ': ' ' };
const t = (v) => String(v ?? '').replace(/[₹→←≥≤…’‘“”  ]/g, (c) => SAFE[c]).replace(/[^\x20-\x7E\xA0-\xFF–—•€×÷]/g, '');
const cell = (v) => (v == null || v === '' ? '—' : t(v));

function sectionTitle(pdf, text, x, y) {
  pdf.setFillColor(...BRAND); pdf.rect(x, y - 3.6, 1.2, 4.6, 'F');
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11.5); pdf.setTextColor(...INK); pdf.text(t(text), x + 3, y);
  return y + 4;
}

function ring(pdf, cx, cy, r, pct, color, track) {
  pdf.setLineWidth(2.2); pdf.setDrawColor(...track); pdf.circle(cx, cy, r, 'S');
  const a0 = -Math.PI / 2; const a1 = a0 + (Math.max(0, Math.min(100, pct)) / 100) * Math.PI * 2;
  pdf.setDrawColor(...color);
  const steps = Math.max(2, Math.round((a1 - a0) / 0.08));
  for (let i = 0; i < steps; i++) { const u = a0 + ((a1 - a0) * i) / steps; const v = a0 + ((a1 - a0) * (i + 1)) / steps; pdf.line(cx + r * Math.cos(u), cy + r * Math.sin(u), cx + r * Math.cos(v), cy + r * Math.sin(v)); }
  pdf.setLineWidth(0.2);
}

export async function downloadPdf(doc, orgName = '') {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = pdf.internal.pageSize.getWidth(); const H = pdf.internal.pageSize.getHeight();
  const M = 14; let y = 0;
  const need = (h) => { if (y + h > H - 16) { pdf.addPage(); y = 18; } };

  // ---- cover band
  const CH = 58;
  for (let i = 0; i < 24; i++) { const k = i / 23; pdf.setFillColor(...NAVY.map((c, j) => Math.round(c + (NAVY2[j] - c) * k))); pdf.rect((W / 24) * i, 0, W / 24 + 0.3, CH, 'F'); }
  pdf.setTextColor(147, 180, 230); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.5);
  pdf.text(t(`${orgName ? `${orgName}  ·  ` : ''}${doc.title}`).toUpperCase(), M, 11, { charSpace: 0.6 });
  pdf.setTextColor(255, 255, 255); pdf.setFontSize(18); pdf.text(t(doc.projectLine), M, 21, { maxWidth: W - 2 * M - 58 });
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(9.5); pdf.setTextColor(185, 200, 222); pdf.text(t(doc.period), M, 28);
  const people = doc.cover?.people || [];
  const pw = (W - 2 * M - 58) / Math.max(1, people.length);
  people.forEach(([k, v], i) => {
    const x = M + i * pw;
    pdf.setFontSize(6.5); pdf.setTextColor(138, 162, 196); pdf.setFont('helvetica', 'bold'); pdf.text(t(k).toUpperCase(), x, 40, { charSpace: 0.3 });
    pdf.setFontSize(9); pdf.setTextColor(255, 255, 255); pdf.text(t(v), x, 45.5, { maxWidth: pw - 3 });
  });
  // health pill + progress ring
  const hc = HEALTH_C[doc.health] || [148, 163, 184];
  const hl = t({ GREEN: 'On track', AMBER: 'At risk', RED: 'Off track' }[doc.health] || '—');
  pdf.setFillColor(255, 255, 255); pdf.setGState?.(new pdf.GState({ opacity: 0.12 })); pdf.roundedRect(W - M - 30, 6, 30, 7, 3.5, 3.5, 'F'); pdf.setGState?.(new pdf.GState({ opacity: 1 }));
  pdf.setFillColor(...hc); pdf.circle(W - M - 26, 9.5, 1.2, 'F');
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8); pdf.setTextColor(255, 255, 255); pdf.text(hl, W - M - 23, 10.6);
  const cx = W - M - 40; const cy = 36;
  ring(pdf, cx, cy, 11, doc.cover?.progress ?? 0, [96, 165, 250], [40, 62, 96]);
  pdf.setFontSize(13); pdf.setTextColor(255, 255, 255); pdf.text(`${doc.cover?.progress ?? 0}%`, cx, cy + 1.5, { align: 'center' });
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6); pdf.setTextColor(159, 179, 207); pdf.text(t((doc.cover?.progressLabel || 'complete').toUpperCase()), cx, cy + 5, { align: 'center' });
  let ry = 28.5;
  if (doc.cover?.expected != null) { pdf.setFontSize(6.3); pdf.setTextColor(138, 162, 196); pdf.text('EXPECTED BY TODAY', W - M - 25, ry); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10); pdf.setTextColor(255, 255, 255); pdf.text(`${doc.cover.expected}%`, W - M - 25, ry + 4.5); ry += 10; pdf.setFont('helvetica', 'normal'); }
  pdf.setFontSize(6.3); pdf.setTextColor(138, 162, 196); pdf.text('SCHEDULE', W - M - 25, ry);
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.5); pdf.setTextColor(...({ bad: [252, 165, 165], warn: [252, 211, 77], ok: [134, 239, 172] }[doc.cover?.scheduleTone] || [255, 255, 255]));
  pdf.text(t(doc.cover?.schedule || ''), W - M - 25, ry + 4, { maxWidth: 25 });
  y = CH + 9;

  // ---- executive summary + scorecard
  const sw = (W - 2 * M) * 0.62; const cw = W - 2 * M - sw - 4;
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8.6);
  const lines = (doc.summary || []).map((x) => ({ ...x, l: pdf.splitTextToSize(t(x.text), sw - 12) }));
  const sh = Math.max(14 + lines.reduce((a, x) => a + x.l.length * 4 + 2, 0), 14 + (doc.rag || []).length * 6.2);
  pdf.setDrawColor(...LINE); pdf.setFillColor(255, 255, 255); pdf.roundedRect(M, y, sw, sh, 2.5, 2.5, 'FD'); pdf.roundedRect(M + sw + 4, y, cw, sh, 2.5, 2.5, 'FD');
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10.5); pdf.setTextColor(...INK); pdf.text('Executive summary', M + 5, y + 7); pdf.text('Scorecard', M + sw + 9, y + 7);
  let ly = y + 13.5;
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8.6);
  for (const x of lines) { pdf.setFillColor(...DOT[x.tone || 'muted']); pdf.circle(M + 6.5, ly - 1.1, 1.1, 'F'); pdf.setTextColor(...SOFT); pdf.text(x.l, M + 10, ly); ly += x.l.length * 4 + 2; }
  let gy = y + 13.5;
  for (const r of doc.rag || []) {
    pdf.setFillColor(...DOT[r.tone || 'muted']); pdf.circle(M + sw + 10.5, gy - 1.1, 1.3, 'F');
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8.2); pdf.setTextColor(...SOFT); pdf.text(t(r.label), M + sw + 14, gy);
    pdf.setFontSize(7.6); pdf.setTextColor(...(TONE[r.tone] || MUTED)); pdf.text(t(r.value), M + sw + cw, gy, { align: 'right', maxWidth: cw - 30 });
    pdf.setDrawColor(...LINE); if (r !== doc.rag.at(-1)) pdf.line(M + sw + 9, gy + 2.3, M + sw + cw - 4, gy + 2.3);
    gy += 6.2;
  }
  y += sh + 6;

  // ---- KPI boxes
  const per = doc.kpis.length % 5 === 0 ? 5 : 4; const gap = 3; const bw = (W - 2 * M - gap * (per - 1)) / per; const bh = 21;
  need(Math.ceil(doc.kpis.length / per) * (bh + gap));
  doc.kpis.forEach((k, i) => {
    const x = M + (i % per) * (bw + gap); const yy = y + Math.floor(i / per) * (bh + gap);
    pdf.setDrawColor(...LINE); pdf.setFillColor(...(k.confidential ? [255, 252, 245] : [255, 255, 255])); pdf.roundedRect(x, yy, bw, bh, 2, 2, 'FD');
    pdf.setFillColor(...(k.confidential ? [245, 158, 11] : DOT[k.tone] || BRAND)); pdf.rect(x + 1, yy, bw - 2, 0.9, 'F');
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(6.6); pdf.setTextColor(...MUTED); pdf.text(t(k.label).toUpperCase(), x + 3, yy + 5.5, { charSpace: 0.2 });
    pdf.setFontSize(per === 5 ? 12.5 : 14); pdf.setTextColor(...(k.tone === 'bad' ? TONE.bad : k.tone === 'warn' ? TONE.warn : INK)); pdf.text(t(k.value), x + 3, yy + 12.8);
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6.6); pdf.setTextColor(...MUTED); pdf.text(pdf.splitTextToSize(t(k.hint || ''), bw - 5).slice(0, 2), x + 3, yy + 16.6);
  });
  y += Math.ceil(doc.kpis.length / per) * (bh + gap) + 4;

  // ---- charts
  if (doc.burnup?.length > 1) { need(62); y = lineChart(pdf, 'Burn-up — tasks done vs planned (cumulative)', doc.burnup.map((p) => p.date), [
    { name: 'Done', data: doc.burnup.map((p) => p.done), color: [22, 163, 74] }, { name: 'Planned', data: doc.burnup.map((p) => p.planned), color: BRAND }, { name: 'Scope', data: doc.burnup.map((p) => p.scope), color: [203, 213, 225], dash: true }], M, y, W - 2 * M, 44) + 5; }
  if (doc.burndown?.length > 1) { need(62); y = lineChart(pdf, 'Burndown — tasks still open', doc.burndown.map((p) => p.date), [
    { name: 'Actual', data: doc.burndown.map((p) => p.remaining), color: BRAND }, { name: 'Ideal', data: doc.burndown.map((p) => p.ideal), color: [148, 163, 184], dash: true }], M, y, W - 2 * M, 44) + 5; }
  if (doc.chart && doc.chart.hours.some((v) => v > 0)) { need(60); y = barChart(pdf, doc.chart, M, y, W - 2 * M, 38) + 5; }

  // ---- phases (visual)
  if (doc.phases?.length) { need(16 + doc.phases.length * 8); y = phaseBars(pdf, doc.phases, M, y, W - 2 * M) + 5; }

  // ---- budget block (confidential)
  if (doc.budget?.spent != null) { need(30); y = budgetBlock(pdf, doc.budget, doc.projectProgress ?? doc.cover?.progress, M, y, W - 2 * M) + 5; }

  // ---- tables
  for (const s of doc.sections) {
    need(22);
    y = sectionTitle(pdf, `${s.title}${s.rows.length ? `  (${s.rows.length})` : ''}`, M, y);
    if (!s.rows.length) {
      pdf.setDrawColor(...LINE); pdf.setFillColor(...PANEL); pdf.roundedRect(M, y, W - 2 * M, 8, 1.5, 1.5, 'FD');
      pdf.setFont('helvetica', 'italic'); pdf.setFontSize(8.3); pdf.setTextColor(...MUTED); pdf.text(t(s.empty || 'Nothing to show.'), M + 3, y + 5.3); y += 14; continue;
    }
    const tones = s.rows.map((r) => r._tone);
    autoTable(pdf, {
      startY: y + 0.5, margin: { left: M, right: M },
      head: [s.columns.map((c) => t(c.label).toUpperCase())],
      body: s.rows.map((r) => s.columns.map((c) => cell(r[c.key]))),
      styles: { font: 'helvetica', fontSize: 8.2, cellPadding: { top: 2, bottom: 2, left: 2.2, right: 2.2 }, textColor: INK, lineColor: LINE, lineWidth: { bottom: 0.15 }, overflow: 'linebreak' },
      headStyles: { fillColor: [241, 245, 249], textColor: [71, 85, 105], fontStyle: 'bold', fontSize: 6.8, lineWidth: 0 },
      alternateRowStyles: { fillColor: [252, 253, 254] },
      columnStyles: Object.fromEntries(s.columns.map((c, i) => [i, { halign: c.align || 'left', ...(c.key === 'key' ? { textColor: MUTED, fontSize: 7.4 } : {}), ...(c.grow ? {} : { cellWidth: 'wrap' }) }])),
      didParseCell: (h) => { if (h.section === 'body' && ROW_FILL[tones[h.row.index]]) { h.cell.styles.fillColor = ROW_FILL[tones[h.row.index]]; if (tones[h.row.index] === 'bad' && h.column.index === 1) h.cell.styles.textColor = TONE.bad; } },
    });
    y = pdf.lastAutoTable.finalY + 8;
  }

  // ---- footer on every page
  const pages = pdf.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    pdf.setPage(i); pdf.setDrawColor(...LINE); pdf.line(M, H - 11, W - M, H - 11);
    pdf.setFontSize(7.2); pdf.setTextColor(...MUTED); pdf.setFont('helvetica', 'normal');
    pdf.text(t(`${doc.projectLine} · ${doc.title} · generated ${new Date(doc.generatedAt).toLocaleString('en-GB')}`), M, H - 6.5);
    if (doc.budget || doc.kpis.some((k) => k.confidential)) { pdf.setTextColor(154, 52, 18); pdf.setFont('helvetica', 'bold'); pdf.text('CONFIDENTIAL', W / 2 + 30, H - 6.5); pdf.setFont('helvetica', 'normal'); pdf.setTextColor(...MUTED); }
    pdf.text(`Page ${i} of ${pages}`, W - M, H - 6.5, { align: 'right' });
  }
  pdf.save(`${doc.fileBase}.pdf`);
}

const dm = (s) => new Date(`${s}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function frame(pdf, title, x, y, w, h) {
  pdf.setDrawColor(...LINE); pdf.setFillColor(255, 255, 255); pdf.roundedRect(x, y, w, h + 14, 2.5, 2.5, 'FD');
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10); pdf.setTextColor(...INK); pdf.text(t(title), x + 5, y + 6.5);
  return y + 10;
}

function lineChart(pdf, title, labels, series, x, y, w, h) {
  const top = frame(pdf, title, x, y, w, h);
  const ix = x + 12; const iw = w - 18; const ih = h - 6;
  const max = Math.max(1, ...series.flatMap((s) => s.data.filter((v) => v != null)));
  const px = (i) => ix + (labels.length === 1 ? 0 : (i / (labels.length - 1)) * iw); const py = (v) => top + ih - (v / max) * ih;
  pdf.setFontSize(6.5); pdf.setTextColor(...MUTED);
  for (let k = 0; k <= 4; k++) { const v = (max * k) / 4; pdf.setDrawColor(238, 242, 247); pdf.line(ix, py(v), ix + iw, py(v)); pdf.text(String(Math.round(v * 10) / 10), ix - 2, py(v) + 1, { align: 'right' }); }
  for (const s of [...series].reverse()) {
    pdf.setDrawColor(...s.color); pdf.setLineWidth(s.dash ? 0.35 : 0.7); if (s.dash) pdf.setLineDashPattern([1.2, 1.2], 0);
    for (let i = 1; i < s.data.length; i++) if (s.data[i] != null && s.data[i - 1] != null) pdf.line(px(i - 1), py(s.data[i - 1]), px(i), py(s.data[i]));
    pdf.setLineDashPattern([], 0); pdf.setLineWidth(0.2);
  }
  const step = Math.ceil(labels.length / 8);
  labels.forEach((l, i) => { if (i % step === 0 || i === labels.length - 1) { pdf.setTextColor(...MUTED); pdf.text(dm(l), px(i), top + ih + 4, { align: 'center' }); } });
  let lx = x + w - 5;
  for (const s of [...series].reverse()) { pdf.setFontSize(7); const tw = pdf.getTextWidth(s.name); lx -= tw; pdf.setTextColor(...SOFT); pdf.text(s.name, lx, y + 6.5); lx -= 4; pdf.setFillColor(...s.color); pdf.rect(lx, y + 4.6, 2.6, 2.6, 'F'); lx -= 4; }
  return y + h + 14;
}

function barChart(pdf, c, x, y, w, h) {
  const top = frame(pdf, `Hours logged per ${c.unit}`, x, y, w, h);
  const ix = x + 8; const iw = w - 12;
  const max = Math.max(1, ...c.hours); const n = c.hours.length; const slot = iw / n; const bw = Math.min(12, slot * 0.6);
  pdf.setDrawColor(...LINE); pdf.line(ix, top + h - 6, ix + iw, top + h - 6);
  c.hours.forEach((v, i) => {
    const bh = (v / max) * (h - 14); const bx = ix + i * slot + (slot - bw) / 2;
    pdf.setFillColor(...BRAND); if (bh > 0) pdf.roundedRect(bx, top + h - 6 - bh, bw, bh, 0.8, 0.8, 'F');
    pdf.setFontSize(6.2); pdf.setTextColor(...MUTED); pdf.text(t(c.labels[i]), bx + bw / 2, top + h - 2, { align: 'center', maxWidth: slot });
    if (v) { pdf.setTextColor(...INK); pdf.text(String(v), bx + bw / 2, top + h - 7.2 - bh, { align: 'center' }); }
  });
  return y + h + 14;
}

function phaseBars(pdf, phases, x, y, w) {
  const h = phases.length * 8 + 6;
  const top = frame(pdf, 'Phases', x, y, w, h - 4);
  const all = phases.flatMap((p) => [p.start, p.finish]).filter(Boolean).sort();
  const t0 = Date.parse(all[0]); const t1 = Date.parse(all.at(-1)) + 864e5;
  const nx = x + 5; const tx = x + 55; const tw = w - 80;
  const px = (d) => tx + ((Date.parse(d) - t0) / (t1 - t0)) * tw;
  const today = new Date().toISOString().slice(0, 10);
  phases.forEach((p, i) => {
    const yy = top + 2 + i * 8;
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8); pdf.setTextColor(...INK); pdf.text(t(p.name), nx, yy + 3, { maxWidth: 48 });
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6.3); pdf.setTextColor(...MUTED); pdf.text(`${p.done}/${p.tasks} tasks · ${p.logged}/${p.estimate} h`, nx, yy + 6.2);
    pdf.setFillColor(...PANEL); pdf.roundedRect(tx, yy, tw, 5.5, 1, 1, 'F');
    if (p.start && p.finish) {
      const a = px(p.start); const b = px(p.finish) + (864e5 / (t1 - t0)) * tw;
      const late = p.finish < today && p.progress < 100;
      pdf.setFillColor(...(late ? [254, 226, 226] : [219, 230, 251])); pdf.roundedRect(a, yy + 0.9, Math.max(1, b - a), 3.7, 0.8, 0.8, 'F');
      pdf.setFillColor(...(late ? DOT.bad : p.progress >= 100 ? DOT.ok : BRAND)); if (p.progress > 0) pdf.roundedRect(a, yy + 0.9, Math.max(0.8, ((b - a) * p.progress) / 100), 3.7, 0.8, 0.8, 'F');
    }
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8); pdf.setTextColor(...INK); pdf.text(`${p.progress}%`, x + w - 5, yy + 3, { align: 'right' });
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6.3); pdf.setTextColor(...MUTED); pdf.text(p.finish ? dm(p.finish) : '—', x + w - 5, yy + 6.2, { align: 'right' });
  });
  if (today >= all[0] && today <= all.at(-1)) { pdf.setDrawColor(245, 158, 11); pdf.setLineWidth(0.5); pdf.line(px(today), top + 1, px(today), top + 2 + phases.length * 8); pdf.setLineWidth(0.2); pdf.setFontSize(6); pdf.setTextColor(180, 83, 9); pdf.text('Today', px(today), top + 4 + phases.length * 8, { align: 'center' }); }
  return y + h + 10;
}

function budgetBlock(pdf, b, progress, x, y, w) {
  const money = (v) => t(new Intl.NumberFormat('en-GB', { style: 'currency', currency: b.currency || 'USD', maximumFractionDigits: 0 }).format(v ?? 0));
  const h = 30;
  pdf.setDrawColor(254, 215, 170); pdf.setFillColor(255, 251, 245); pdf.roundedRect(x, y, w, h, 2.5, 2.5, 'FD');
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10); pdf.setTextColor(...INK); pdf.text('Budget', x + 5, y + 6.5);
  pdf.setFontSize(6.8); pdf.setTextColor(154, 52, 18); pdf.text('CONFIDENTIAL · DIRECTOR AND ADMINISTRATORS ONLY', x + w - 5, y + 6.5, { align: 'right' });
  const cols = [['Spent', money(b.spent)], ['Budget', b.amount == null ? 'Not set' : money(b.amount)], [b.remaining < 0 ? 'Over budget' : 'Remaining', b.remaining == null ? '—' : money(Math.abs(b.remaining))], ['Hourly rate', b.rate == null ? 'Not set' : money(b.rate)], ['Hours logged', `${b.hours} h`]];
  const cw = (w - 10) / cols.length;
  cols.forEach(([k, v], i) => {
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(6.3); pdf.setTextColor(...MUTED); pdf.text(k.toUpperCase(), x + 5 + i * cw, y + 13);
    pdf.setFontSize(11); pdf.setTextColor(...(k === 'Over budget' || (k === 'Spent' && b.remaining < 0) ? TONE.bad : INK)); pdf.text(v, x + 5 + i * cw, y + 18.5);
  });
  if (b.amount) {
    const used = Math.min(100, b.usedPct || 0); const bx = x + 5; const bw = w - 10;
    pdf.setFillColor(...LINE); pdf.roundedRect(bx, y + 22, bw, 2.6, 1.3, 1.3, 'F');
    pdf.setFillColor(...(b.remaining < 0 ? DOT.bad : used > 85 ? DOT.warn : DOT.ok)); pdf.roundedRect(bx, y + 22, Math.max(1, (bw * used) / 100), 2.6, 1.3, 1.3, 'F');
    if (progress != null) { pdf.setDrawColor(...SOFT); pdf.setLineWidth(0.4); pdf.line(bx + (bw * progress) / 100, y + 21, bx + (bw * progress) / 100, y + 25.6); pdf.setLineWidth(0.2); }
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6.5); pdf.setTextColor(...MUTED); pdf.text(`${b.usedPct}% of the budget used · ${progress ?? '—'}% of the work done (marker) · spent = hourly rate × hours logged`, bx, y + 28);
  }
  return y + h + 4;
}

export async function downloadXlsx(doc) {
  const { default: writeExcelFile } = await import('write-excel-file/browser');
  const H = (v) => ({ value: v, fontWeight: 'bold', backgroundColor: '#F4F4F5', borderColor: '#E4E4E7' });
  const FILL = { bad: '#FFF1F3', warn: '#FFF7E6', ok: '#F0FDF4' };
  const summary = [
    [{ value: doc.title, fontWeight: 'bold', fontSize: 16 }],
    [{ value: doc.projectLine, fontWeight: 'bold' }],
    [doc.period],
    [],
    ...doc.meta.map(([k, v]) => [{ value: k, color: '#71717A' }, String(v)]),
    [],
    [H('Executive summary'), H(''), H('')],
    ...(doc.summary || []).map((x) => [{ value: x.text, wrap: true, span: 3, height: 30 }, null, null]),
    [],
    [H('Scorecard'), H('Status'), H('')],
    ...(doc.rag || []).map((r) => [r.label, { value: r.value, fontWeight: 'bold', color: { ok: '#15803D', warn: '#B45309', bad: '#B91C1C' }[r.tone] || '#475569' }, { ok: 'Green', warn: 'Amber', bad: 'Red' }[r.tone] || '—']),
    [],
    [H('Measure'), H('Value'), H('Detail')],
    ...doc.kpis.map((k) => [k.label + (k.confidential ? ' (confidential)' : ''), { value: k.value, fontWeight: 'bold' }, k.hint || '']),
    [],
    [{ value: `Generated ${new Date(doc.generatedAt).toLocaleString('en-GB')}`, color: '#71717A' }],
  ];
  const sheets = [{ data: summary, sheet: 'Summary', columns: [{ width: 26 }, { width: 34 }, { width: 46 }] }];
  if (doc.burndown) sheets.push({ sheet: 'Burndown', data: [[H('Date'), H('Ideal'), H('Remaining')], ...doc.burndown.map((p) => [d(p.date), p.ideal, p.remaining ?? ''])], columns: [{ width: 16 }, { width: 10 }, { width: 12 }] });
  if (doc.burnup) sheets.push({ sheet: 'Burn-up', data: [[H('Date'), H('Planned (cumulative)'), H('Done (cumulative)'), H('Total scope')], ...doc.burnup.map((p) => [d(p.date), p.planned, p.done, p.scope])], columns: [{ width: 16 }, { width: 20 }, { width: 18 }, { width: 14 }] });
  if (doc.chart) sheets.push({ sheet: `Hours per ${doc.chart.unit}`, data: [[H(doc.chart.unit === 'day' ? 'Day' : 'Week'), H('Hours'), H('Tasks completed')], ...doc.chart.labels.map((l, i) => [l, doc.chart.hours[i], doc.chart.completed[i]])], columns: [{ width: 18 }, { width: 10 }, { width: 16 }] });
  const used = new Set(sheets.map((s) => s.sheet));
  for (const s of doc.sections) {
    let name = s.title.replace(/[\\/?*[\]:]/g, '').slice(0, 31);
    while (used.has(name)) name = `${name.slice(0, 28)} ${used.size}`;
    used.add(name);
    const rows = s.rows.length ? s.rows.map((r) => s.columns.map((c) => {
      const v = r[c.key];
      return { value: typeof v === 'number' ? v : cell(v), ...(FILL[r._tone] && { backgroundColor: FILL[r._tone] }), ...(c.align === 'right' && { align: 'right' }) };
    })) : [[{ value: s.empty || 'Nothing to show.', color: '#71717A' }]];
    sheets.push({ sheet: name, data: [s.columns.map((c) => H(c.label)), ...rows], columns: s.columns.map((c) => ({ width: c.width || 14 })), stickyRowsCount: 1 });
  }
  await writeExcelFile(sheets).toFile(`${doc.fileBase}.xlsx`);
}
