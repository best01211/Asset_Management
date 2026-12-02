import { records } from '@/lib/purchase-csv'
import { kinds, type Line } from '@/lib/card-statements'
const headers = ['거래일', '가맹점', '유형', '원거래금액', '청구금액', '회차']
export const template = headers.join(',') + '\r\n'
async function excel(bytes: Uint8Array) {
  const { unzipSync, strFromU8 } = await import('fflate')
  let size = 0
  const xml = unzipSync(bytes, {
    filter: (entry) => {
      if (!['xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml'].includes(entry.name)) return false
      size += entry.originalSize
      if (size > 2 * 1024 * 1024) throw Error('압축 해제한 표가 너무 큽니다.')
      return true
    },
  })
  function doc(key: string) {
    if (!xml[key]) throw Error('첫 번째 워크시트를 확인하세요.')
    const parsed = new DOMParser().parseFromString(strFromU8(xml[key]), 'application/xml')
    if (parsed.querySelector('parsererror')) throw Error('Excel 문서를 읽을 수 없습니다.')
    return parsed
  }
  const strings = xml['xl/sharedStrings.xml']
    ? [...doc('xl/sharedStrings.xml').querySelectorAll('si')].map((s) => s.textContent || '')
    : []
  return [...doc('xl/worksheets/sheet1.xml').querySelectorAll('sheetData row')].map((row) => {
    const values: string[] = []
    for (const c of row.querySelectorAll('c')) {
      if (c.querySelector('f')) throw Error('수식 셀을 값으로 저장하세요.')
      const column = c.getAttribute('r')?.match(/^([A-F])\d+$/)?.[1]
      if (!column) throw Error('A~F열 표준 양식을 사용하세요.')
      const v = c.querySelector('v')?.textContent || ''
      values[column.charCodeAt(0) - 65] =
        c.getAttribute('t') === 's'
          ? strings[Number(v)] || ''
          : c.getAttribute('t') === 'inlineStr'
            ? c.textContent || ''
            : v
    }
    return values
  })
}
async function pdfRows(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href
  const task = pdfjs.getDocument({ data: bytes.slice() })
  try {
    const document = await task.promise
    if (document.numPages > 5) throw Error('텍스트 PDF는 5쪽까지 지원합니다.')
    const rows: string[][] = []
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber)
      const content = await page.getTextContent()
      const text = content.items
        .flatMap((item) =>
          'str' in item ? [item.str.replace(/\x00+$/g, '') + (item.hasEOL ? '\n' : '')] : [],
        )
        .join('')
        .trim()
      if (!text) throw Error('스캔 PDF는 지원하지 않습니다. CSV 또는 Excel 파일을 사용하세요.')
      const part = records(text)
      if (pageNumber > 1 && part[0]?.join(',') === headers.join(',')) part.shift()
      rows.push(...part)
    }
    return rows
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException')
      throw Error('암호화된 PDF는 지원하지 않습니다.')
    throw error
  } finally {
    await task.destroy()
  }
}
export async function importFile(file: File) {
  if (file.size > 512 * 1024) throw Error('512KB 이하의 파일을 선택하세요.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const ext = file.name.toLowerCase().split('.').pop()
  if (ext !== 'csv' && ext !== 'xlsx' && ext !== 'pdf')
    throw Error('이 파일 형식의 카드사 양식은 지원하지 않습니다. CSV 또는 XLSX 표준 양식을 사용하세요.')
  const sheet =
    ext === 'pdf'
      ? await pdfRows(bytes)
      : ext === 'xlsx'
        ? await excel(bytes)
        : records(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  const metadata: Record<string, string> = {}
  while (
    sheet.length &&
    ['카드명', '납부월', '결제일', '청구총액', '이용시작', '이용종료'].includes(sheet[0][0])
  ) {
    const [key, value] = sheet.shift()!
    if (metadata[key] || !value) throw Error('명세서 머리글이 중복되었거나 비어 있습니다.')
    metadata[key] = value
  }
  const [header, ...rows] = sheet
  if (header?.join(',') !== headers.join(',') || !rows.length || rows.length > 100)
    throw Error('표준 양식의 열 순서와 1~100개 행을 확인하세요.')
  const items: Line[] = rows.map(([date, merchant, kind, original, amount, round], i) => {
    if (
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      !merchant?.trim() ||
      merchant.length > 200 ||
      !kinds.includes(kind as Line['kind']) ||
      !/^\d{1,18}$/.test(original) ||
      !/^-?\d{1,18}$/.test(amount)
    )
      throw Error(String(i + 2) + '행의 날짜, 유형, 금액을 확인하세요.')
    return {
      date,
      merchant,
      kind: kind as Line['kind'],
      original,
      amount: BigInt(amount).toString(),
      round: round || '',
      tx: '',
    }
  })
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return {
    items,
    metadata,
    hash: [...new Uint8Array(digest)].map((v) => v.toString(16).padStart(2, '0')).join(''),
  }
}
