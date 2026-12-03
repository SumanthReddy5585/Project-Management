// Download a report as a PDF (vector, A4) or an Excel workbook. Both libraries are loaded only when used.
import { d } from './reportDoc.js';

const BRAND = [10, 61, 240];
const INK = [24, 24, 27];
const MUTED = [113, 113, 122];
const LINE = [228, 228, 231];
const TONE = { ok: [21, 128, 61], warn: [180, 83, 9], bad: [190, 18, 60] };
const ROW_FILL = { bad: [255, 241, 243], warn: [255, 247, 230], ok: [240, 253, 244] };

const cell = (v) => (v == null || v === '' ? '—' : String(v));

export async function downloadPdf(doc, orgName = '') {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = pdf.internal.pageSize.getWidth(); const H = pdf.internal.pageSize.getHeight();
  const M = 14; let y = 0;

  // header band
  pdf.setFillColor(...BRAND); pdf.rect(0, 0, W, 30, 'F');
  pdf.setTextColor(255, 255, 255);
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(9); pdf.text(`${orgName ? `${orgName} · ` : ''}${doc.title}`.toUpperCase(), M, 10);
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(17); pdf.text(doc.projectLine, M, 19, { maxWidth: W - 2 * M });
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10); pdf.text(doc.period, M, 26);
  y = 38;

  // facts
  pdf.setFontSize(9);
  const colW = (W - 2 * M) / 2;
  doc.meta.forEach(([k, v], i) => {
    const x = M + (i % 2) * colW; const yy = y + Math.floor(i / 2) * 6;
    pdf.setTextColor(...MUTED); pdf.text(k, x, yy);
    pdf.setTextColor(...INK); pdf.setFont('helvetica', 'bold'); pdf.text(String(v), x + 30, yy, { maxWidth: colW - 32 }); pdf.setFont('helvetica', 'normal');
  });
  y += Math.ceil(doc.meta.length / 2) * 6 + 4;

  // KPI boxes, four per row
  const per = 4; const gap = 3; const bw = (W - 2 * M - gap * (per - 1)) / per; const bh = 20;
  doc.kpis.forEach((k, i) => {
    const x = M + (i % per) * (bw + gap); const yy = y + Math.floor(i / per) * (bh + gap);
    pdf.setDrawColor(...LINE); pdf.setFillColor(250, 250, 250); pdf.roundedRect(x, yy, bw, bh, 2, 2, 'FD');
    pdf.setFontSize(7.5); pdf.setTextColor(...MUTED); pdf.text(k.label.toUpperCase(), x + 3, yy + 5);
    pdf.setFontSize(14); pdf.setFont('helvetica', 'bold'); pdf.setTextColor(...(TONE[k.tone === 'ok' ? '' : k.tone] || INK)); pdf.text(k.value, x + 3, yy + 12.5);
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(7); pdf.setTextColor(...MUTED); pdf.text(k.hint || '', x + 3, yy + 17, { maxWidth: bw - 5 });
  });
  y += Math.ceil(doc.kpis.length / per) * (bh + gap) + 4;

  // chart
  if (doc.chart && doc.chart.hours.some((v) => v > 0)) y = barChart(pdf, doc.chart, M, y, W - 2 * M, 42) + 6;
  if (doc.burndown?.length > 1) y = burndown(pdf, doc.burndown, M, y, W - 2 * M, 48) + 6;

  // sections
  for (const s of doc.sections) {
    if (y > H - 40) { pdf.addPage(); y = 18; }
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11.5); pdf.setTextColor(...INK);
    pdf.text(`${s.title}${s.rows.length ? `  (${s.rows.length})` : ''}`, M, y);
    y += 2.5;
    if (!s.rows.length) {
      pdf.setFont('helvetica', 'italic'); pdf.setFontSize(9); pdf.setTextColor(...MUTED); pdf.text(s.empty || 'Nothing to show.', M, y + 4.5); y += 11; continue;
    }
    const tones = s.rows.map((r) => r._tone);
    autoTable(pdf, {
      startY: y, margin: { left: M, right: M },
      head: [s.columns.map((c) => c.label)],
      body: s.rows.map((r) => s.columns.map((c) => cell(r[c.key]))),
      styles: { font: 'helvetica', fontSize: 8.3, cellPadding: 1.8, textColor: INK, lineColor: LINE, lineWidth: 0.1, overflow: 'linebreak' },
      headStyles: { fillColor: [244, 244, 245], textColor: [63, 63, 70], fontStyle: 'bold', fontSize: 7.8 },
      columnStyles: Object.fromEntries(s.columns.map((c, i) => [i, { halign: c.align || 'left', ...(c.grow ? {} : { cellWidth: 'wrap' }) }])),
      didParseCell: (h) => { if (h.section === 'body' && ROW_FILL[tones[h.row.index]]) { h.cell.styles.fillColor = ROW_FILL[tones[h.row.index]]; if (tones[h.row.index] === 'bad') h.cell.styles.textColor = TONE.bad; } },
    });
    y = pdf.lastAutoTable.finalY + 8;
  }

  // footer on every page
  const pages = pdf.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    pdf.setPage(i); pdf.setFontSize(7.5); pdf.setTextColor(...MUTED); pdf.setFont('helvetica', 'normal');
    pdf.text(`Generated ${new Date(doc.generatedAt).toLocaleString('en-GB')} · O2 Support Hub`, M, H - 7);
    pdf.text(`Page ${i} of ${pages}`, W - M, H - 7, { align: 'right' });
  }
  pdf.save(`${doc.fileBase}.pdf`);
}

function barChart(pdf, c, x, y, w, h) {
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11.5); pdf.setTextColor(...INK); pdf.text(`Hours logged per ${c.unit}`, x, y); y += 4;
  const max = Math.max(1, ...c.hours); const n = c.hours.length; const slot = w / n; const bw = Math.min(14, slot * 0.6);
  pdf.setDrawColor(...LINE); pdf.line(x, y + h, x + w, y + h);
  c.hours.forEach((v, i) => {
    const bh = (v / max) * (h - 8); const bx = x + i * slot + (slot - bw) / 2;
    pdf.setFillColor(...BRAND); if (bh > 0) pdf.roundedRect(bx, y + h - bh, bw, bh, 0.8, 0.8, 'F');
    pdf.setFontSize(6.8); pdf.setTextColor(...MUTED); pdf.text(c.labels[i], bx + bw / 2, y + h + 4, { align: 'center', maxWidth: slot });
    if (v) { pdf.setTextColor(...INK); pdf.text(String(v), bx + bw / 2, y + h - bh - 1.2, { align: 'center' }); }
  });
  return y + h + 6;
}

function burndown(pdf, pts, x, y, w, h) {
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11.5); pdf.setTextColor(...INK); pdf.text('Burndown — tasks still open', x, y); y += 4;
  const max = Math.max(1, ...pts.map((p) => Math.max(p.ideal, p.remaining ?? 0)));
  const px = (i) => x + 8 + (i / (pts.length - 1)) * (w - 10); const py = (v) => y + h - (v / max) * (h - 4);
  pdf.setDrawColor(...LINE); pdf.line(x + 8, y + h, x + w, y + h); pdf.line(x + 8, y, x + 8, y + h);
  pdf.setFontSize(7); pdf.setTextColor(...MUTED); pdf.text(String(max), x + 6, y + 3, { align: 'right' }); pdf.text('0', x + 6, y + h, { align: 'right' });
  pdf.setLineDashPattern([1.2, 1.2], 0); pdf.setDrawColor(161, 161, 170);
  for (let i = 1; i < pts.length; i++) pdf.line(px(i - 1), py(pts[i - 1].ideal), px(i), py(pts[i].ideal));
  pdf.setLineDashPattern([], 0); pdf.setDrawColor(...BRAND); pdf.setLineWidth(0.7);
  for (let i = 1; i < pts.length; i++) if (pts[i].remaining != null && pts[i - 1].remaining != null) pdf.line(px(i - 1), py(pts[i - 1].remaining), px(i), py(pts[i].remaining));
  pdf.setLineWidth(0.2);
  pts.forEach((p, i) => { if (i % Math.ceil(pts.length / 10) === 0 || i === pts.length - 1) { pdf.setTextColor(...MUTED); pdf.text(new Date(`${p.date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }), px(i), y + h + 4, { align: 'center' }); } });
  pdf.setFontSize(7.5); pdf.setTextColor(...BRAND); pdf.text('— Actual', x + w - 34, y + 2); pdf.setTextColor(...MUTED); pdf.text('- - Ideal', x + w - 16, y + 2);
  return y + h + 6;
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
    [H('Measure'), H('Value'), H('Detail')],
    ...doc.kpis.map((k) => [k.label, { value: k.value, fontWeight: 'bold' }, k.hint || '']),
    [],
    [{ value: `Generated ${new Date(doc.generatedAt).toLocaleString('en-GB')}`, color: '#71717A' }],
  ];
  const sheets = [{ data: summary, sheet: 'Summary', columns: [{ width: 26 }, { width: 34 }, { width: 46 }] }];
  if (doc.burndown) sheets.push({ sheet: 'Burndown', data: [[H('Date'), H('Ideal'), H('Remaining')], ...doc.burndown.map((p) => [d(p.date), p.ideal, p.remaining ?? ''])], columns: [{ width: 16 }, { width: 10 }, { width: 12 }] });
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
