import { financeCsv } from '@/lib/ledger-csv'
import { type DataRow } from '@/lib/monthly-report'
export async function renderDemoFile(month: string, format: string, rows: DataRow[]) {
  const table: DataRow[] = [['구분', '항목', '금액 (원) 또는 값'], ...rows]
  let blob: Blob
  if (format === 'csv') blob = new Blob([financeCsv(table)], { type: 'text/csv;charset=utf-8' })
  else if (format === 'xlsx') {
    const { reportXlsx } = await import('@/lib/report-xlsx')
    blob = new Blob([Uint8Array.from(reportXlsx(table))], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
  } else {
    const { default: PDF } = await import('pdfkit')
    const response = await fetch(
      new URL('@expo-google-fonts/noto-sans-kr/400Regular/NotoSansKR_400Regular.ttf', import.meta.url),
    )
    if (!response.ok) throw Error('PDF 한글 글꼴을 불러오지 못했습니다.')
    const font = await response.arrayBuffer()
    blob = await new Promise<Blob>((resolve, reject) => {
      const doc = new PDF({ size: 'A4', margin: 48, font: '' }),
        chunks: BlobPart[] = []
      doc.on('data', (b: Uint8Array) => chunks.push(Uint8Array.from(b)))
      doc.on('error', reject)
      doc.on('end', () => resolve(new Blob(chunks, { type: 'application/pdf' })))
      doc
        .font(font)
        .fontSize(19)
        .text(month + ' 금융 보고서')
        .moveDown()
        .fontSize(10)
        .text('금액 단위 원')
        .moveDown()
      for (const [section, label, value] of rows)
        doc.text(section + ' / ' + label + '  ' + value, { lineGap: 4 })
      doc.end()
    })
  }
  return blob
}
export function downloadFile(month: string, version: number | null, format: string, blob: Blob) {
  const url = URL.createObjectURL(blob),
    anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'finance-' + month + '-' + (version ? 'v' + version : 'current') + '.' + format
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
