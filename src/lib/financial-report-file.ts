import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import PDFDocument from 'pdfkit'
import { financeCsv } from './ledger-csv'
import { reportXlsx } from './report-xlsx'
import type { DataRow } from './monthly-report'
async function pdf(month: string, rows: DataRow[]) {
  const fontFile = join(
    process.cwd(),
    'node_modules',
    '@expo-google-fonts',
    'noto-sans-kr',
    '400Regular',
    'NotoSansKR_400Regular.ttf',
  )
  const font = await readFile(fontFile)
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 48, right: 48, bottom: 48, left: 48 } })
    const chunks: Buffer[] = []
    doc.on('data', (chunk: Buffer) => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
    doc
      .font(font)
      .fontSize(19)
      .text(month + ' 금융 보고서')
    doc.moveDown().fontSize(10).text('금액 단위 원').moveDown()
    for (const [section, item, value] of rows) doc.text(section + ' / ' + item + '  ' + value, { lineGap: 4 })
    doc.end()
  })
}

export const mime: Record<string, string> = {
  csv: 'text/csv;charset=utf-8',
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}
export async function renderFile(title: string, format: string, rows: DataRow[]) {
  const table: DataRow[] = [['구분', '항목', '금액 (원) 또는 값'], ...rows]
  if (format === 'pdf') return pdf(title, rows)
  return format === 'csv' ? Buffer.from(financeCsv(table)) : Buffer.from(reportXlsx(table))
}
