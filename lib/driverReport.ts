// Driver Report: what each driver earned, trip by trip, from the frozen
// numbers of finished trips. One model feeds the screen, the PDF and Excel.

import { formatDateUS } from '@/lib/dateUtils'
import { money, type Driver, type Settlement, type SheetRow } from '@/lib/driverSplit'

export const EVERYONE = 'all'
export const UBER = 'uber'

const cents = (n: number) => Math.round(n * 100)
export const sum = (list: number[]) => list.reduce((t, n) => t + cents(n), 0) / 100

export interface Totals {
  trips: number
  fares: number
  provider: number
  company: number
  paid: number
  owed: number
}
export interface PersonLine extends Totals { id: string; name: string }

export interface DriverReport {
  who: string
  name: string
  from: string
  to: string
  trips: Settlement[]
  people: PersonLine[]
  totals: Totals
  owedOtherDates: number
  notCounted: number
}

const totalsOf = (list: Settlement[]): Totals => {
  const drivers = list.filter(s => s.provider === 'driver')
  return {
    trips: list.length,
    fares: sum(list.map(s => s.net_amount)),
    provider: sum(list.map(s => s.provider_amount)),
    company: sum(list.map(s => s.company_amount)),
    paid: sum(drivers.filter(s => s.paid_at).map(s => s.provider_amount)),
    owed: sum(drivers.filter(s => !s.paid_at).map(s => s.provider_amount)),
  }
}

const idOf = (s: Settlement) => (s.provider === 'uber' ? UBER : s.driver_id || s.driver_name || '')

export function buildDriverReport({ rows, owed, drivers, who, from, to, today }: {
  rows: SheetRow[]; owed: Settlement[]; drivers: Driver[]; who: string; from: string; to: string; today: string
}): DriverReport {
  const nameOf = (id: string, fallback?: string | null) =>
    id === UBER ? 'Uber' : drivers.find(d => d.id === id)?.name.trim() || fallback || 'Driver'
  const mine = (id: string | null | undefined) => who === EVERYONE || id === who

  const trips = rows.flatMap(r => (r.settlement && mine(idOf(r.settlement)) ? [r.settlement] : []))
    .sort((a, b) => a.trip_date.localeCompare(b.trip_date) || a.customer_name.localeCompare(b.customer_name))
  const inReport = new Set(trips.map(s => s.id))

  const groups = new Map<string, Settlement[]>()
  trips.forEach(s => groups.set(idOf(s), [...(groups.get(idOf(s)) || []), s]))
  const people = Array.from(groups, ([id, list]) => ({ id, name: nameOf(id, list[0].driver_name), ...totalsOf(list) }))
    .sort((a, b) => Number(a.id === UBER) - Number(b.id === UBER) || a.name.localeCompare(b.name))

  return {
    who, from, to, trips, people,
    name: who === EVERYONE ? 'All drivers and Uber' : nameOf(who),
    totals: totalsOf(trips),
    owedOtherDates: sum(owed.filter(s => mine(idOf(s)) && !inReport.has(s.id)).map(s => s.provider_amount)),
    notCounted: rows.filter(r => !r.settlement && r.date <= today
      && (who === EVERYONE || mine(r.assignment?.provider === 'uber' ? UBER : r.assignment?.driver_id))).length,
  }
}

export const shareLabel = (s: Settlement) =>
  s.company_pct === null ? 'Uber cost' : `${Math.round((100 - s.company_pct) * 100) / 100}%`
export const carLabel = (s: Settlement) =>
  s.provider === 'uber' ? 'Uber' : [s.vehicle_name, s.modality === 'own_vehicle' ? 'own car' : 'company car'].filter(Boolean).join(', ')
export const paidLabel = (s: Settlement) =>
  s.provider === 'uber' ? '—' : s.paid_at ? new Date(s.paid_at).toLocaleDateString('en-US') : 'Not paid'
export const periodLabel = (r: DriverReport) =>
  r.from === r.to ? formatDateUS(r.from) : `${formatDateUS(r.from)} to ${formatDateUS(r.to)}`

const fileName = (r: DriverReport, ext: string) => {
  const who = r.who === EVERYONE ? 'all' : r.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase()
  return `driver-report-${who || 'driver'}_${r.from}_to_${r.to}.${ext}`
}

// The PDF's built-in font only has Western European letters.
const pdfText = (s: string) => s.replace(/→/g, 'to').replace(/−/g, '-').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7e\xa0-\xff]/g, '').trim()

export async function downloadPdf(r: DriverReport) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' })
  const all = r.who === EVERYONE
  const left = 40
  const width = doc.internal.pageSize.getWidth()
  const height = doc.internal.pageSize.getHeight()
  const gold: [number, number, number] = [138, 109, 20]

  doc.setFont('helvetica', 'bold').setFontSize(10).setTextColor(...gold).text('EXPRESS LYFT', left, 42)
  doc.setFontSize(20).setTextColor(20).text(pdfText(r.name), left, 68)
  doc.setFont('helvetica', 'normal').setFontSize(11).setTextColor(90).text(`Driver report, ${periodLabel(r)}`, left, 86)

  const t = r.totals
  const boxes = r.who === UBER
    ? [['Trips', String(t.trips)], ['Fares, no tax', money(t.fares)], ['Uber charged', money(t.provider)], ['Company', money(t.company)]]
    : [['Trips', String(t.trips)], [all ? 'Drivers and Uber' : 'Driver earned', money(t.provider)], ['Company', money(t.company)], [all ? 'Paid to drivers' : 'Paid to driver', money(t.paid)], ['Still owed', money(t.owed)]]
  boxes.forEach(([label, value], i) => {
    const x = left + i * 142
    doc.setFontSize(9).setTextColor(90).text(label, x, 116)
    doc.setFont('helvetica', 'bold').setFontSize(15).setTextColor(20).text(pdfText(value), x, 134)
    doc.setFont('helvetica', 'normal')
  })

  const style = {
    theme: 'plain' as const,
    margin: { left, right: left, bottom: 44 },
    styles: { font: 'helvetica', fontSize: 9, cellPadding: 5, textColor: 30, lineColor: 215, lineWidth: { bottom: 0.5 } },
    headStyles: { fontStyle: 'bold' as const, textColor: gold },
    footStyles: { fontStyle: 'bold' as const },
    showFoot: 'lastPage' as const,
  }
  const right = (...cols: number[]) => Object.fromEntries(cols.map(c => [c, { halign: 'right' as const }]))
  // Column styles only reach the body, so headings and totals follow here.
  const align = (cols: number[]) => (d: any) => { if (cols.includes(d.column.index)) d.cell.styles.halign = 'right' }
  let y = 154

  if (all) {
    autoTable(doc, {
      ...style, startY: y, columnStyles: right(1, 2, 3, 4, 5, 6), didParseCell: align([1, 2, 3, 4, 5, 6]),
      head: [['Who', 'Trips', 'Fares, no tax', 'Driver / Uber', 'Company', 'Paid', 'Still owed']],
      body: r.people.map(p => [p.name, String(p.trips), money(p.fares), money(p.provider), money(p.company), p.id === UBER ? '-' : money(p.paid), p.id === UBER ? '-' : money(p.owed)].map(pdfText)),
      foot: [['Total', String(t.trips), money(t.fares), money(t.provider), money(t.company), money(t.paid), money(t.owed)].map(pdfText)],
    })
    y = (doc as any).lastAutoTable.finalY + 24
  }

  const lead = (s: Settlement) => [formatDateUS(s.trip_date), ...(all ? [s.provider === 'uber' ? 'Uber' : s.driver_name || 'Driver'] : []), s.customer_name, `${s.leg === 'return' ? 'Return: ' : ''}${s.route}`, carLabel(s)]
  const n = all ? 5 : 4
  const numeric = [n, n + 1, n + 2, n + 3]
  autoTable(doc, {
    ...style, startY: y, rowPageBreak: 'avoid', didParseCell: align(numeric), columnStyles: right(...numeric),
    head: [['Date', ...(all ? ['Who'] : []), 'Customer', 'Trip', 'Car', 'Fare, no tax', 'Share', r.who === UBER ? 'Uber charged' : all ? 'Driver / Uber' : 'Driver gets', 'Company', 'Paid on']],
    body: r.trips.map(s => [...lead(s), money(s.net_amount), shareLabel(s), money(s.provider_amount), money(s.company_amount), paidLabel(s)].map(pdfText)),
    foot: [['Total', ...Array(n - 1).fill(''), money(t.fares), '', money(t.provider), money(t.company), ''].map(pdfText)],
  })

  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i).setFont('helvetica', 'normal').setFontSize(8).setTextColor(110)
    doc.text('Finished trips only. Amounts are before tax.', left, height - 22)
    doc.text(`Page ${i} of ${pages}`, width - left, height - 22, { align: 'right' })
  }
  doc.save(fileName(r, 'pdf'))
}

export async function downloadExcel(r: DriverReport) {
  const { default: writeExcelFile } = await import('write-excel-file/browser')
  const head = (...labels: string[]) => labels.map(value => ({ value, fontWeight: 'bold' as const }))
  const usd = (value: number, bold = false) => ({ value, type: Number, format: '$#,##0.00;[Red]-$#,##0.00', ...(bold ? { fontWeight: 'bold' as const } : {}) })
  const text = (value: string, bold = false) => ({ value, type: String, ...(bold ? { fontWeight: 'bold' as const } : {}) })
  const date = (iso: string) => ({ value: new Date(`${iso.slice(0, 10)}T00:00:00Z`), type: Date, format: 'mm/dd/yyyy' })
  const localDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA')
  const t = r.totals

  const summary = [
    [text(`Express Lyft: ${r.name}`, true)],
    [text(`${periodLabel(r)}. Finished trips only, before tax.`)],
    [],
    head('Who', 'Trips', 'Fares, no tax', 'Driver / Uber', 'Company', 'Paid', 'Still owed'),
    ...r.people.map(p => [text(p.name), { value: p.trips, type: Number }, usd(p.fares), usd(p.provider), usd(p.company), p.id === UBER ? null : usd(p.paid), p.id === UBER ? null : usd(p.owed)]),
    [text('Total', true), { value: t.trips, type: Number, fontWeight: 'bold' as const }, usd(t.fares, true), usd(t.provider, true), usd(t.company, true), usd(t.paid, true), usd(t.owed, true)],
  ]
  const detail = [
    head('Date', 'Who', 'Customer', 'Trip', 'Car', 'Fare, no tax', 'Driver %', 'Driver / Uber', 'Company', 'Paid on'),
    ...r.trips.map(s => [
      date(s.trip_date), text(s.provider === 'uber' ? 'Uber' : s.driver_name || 'Driver'), text(s.customer_name),
      text(`${s.leg === 'return' ? 'Return: ' : ''}${s.route}`), text(carLabel(s)), usd(s.net_amount),
      s.company_pct === null ? null : { value: (100 - s.company_pct) / 100, type: Number, format: '0.##%' },
      usd(s.provider_amount), usd(s.company_amount), s.paid_at ? date(localDay(s.paid_at)) : text(paidLabel(s)),
    ]),
  ]
  const widths = (...list: number[]) => list.map(width => ({ width }))
  await writeExcelFile([
    { data: summary as any, sheet: 'Summary', columns: widths(28, 8, 15, 15, 13, 13, 13) },
    { data: detail as any, sheet: 'Trips', columns: widths(12, 22, 24, 48, 28, 14, 10, 15, 13, 13) },
  ]).toFile(fileName(r, 'xlsx'))
}
