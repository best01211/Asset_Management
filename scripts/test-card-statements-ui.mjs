import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import PDFDocument from 'pdfkit'
import { zipSync, strToU8 } from 'fflate'
const resolve = createRequire(import.meta.url).resolve
const { chromium } = await import(
  pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE || 'playwright')).href
).then((m) => m.default || m)
async function main() {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(60000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto((process.env.PREVIEW_ORIGIN || 'http://127.0.0.1:3139') + '/card-statements?mode=demo', {
      waitUntil: 'domcontentloaded',
      timeout: 120000,
    })
    await page.getByRole('button', { name: '명세서 등록', exact: true }).click()
    const modal = page.getByRole('dialog')
    const month = await page.getByLabel('납부월', { exact: true }).inputValue()
    await modal.getByLabel('이용 시작').fill(month + '-01')
    await modal
      .getByLabel('이용 종료')
      .fill(
        new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10),
      )
    await modal.getByLabel('결제일', { exact: true }).fill(month + '-20')
    await modal.getByRole('button', { name: '이용 기간의 거래 불러오기' }).click()
    await modal.getByText(/청구 항목 3건/).waitFor()
    await modal.getByRole('button', { name: '명세서 저장' }).click()
    await page
      .getByText('총 확정 청구액', { exact: true })
      .locator('..')
      .getByText('0원', { exact: true })
      .waitFor()
    await page.getByRole('button', { name: '수정·파일 검토' }).click()
    const items =
      '거래일,가맹점,유형,원거래금액,청구금액,회차\r\n2026-10-03,카드 수수료,수수료·기타,3000,3000,\r\n'
    const pdf = new PDFDocument()
    const chunks = []
    const finished = new Promise((resolve) => pdf.on('end', resolve))
    pdf.on('data', (chunk) => chunks.push(chunk))
    pdf
      .font(resolve('@expo-google-fonts/noto-sans-kr/400Regular/NotoSansKR_400Regular.ttf'))
      .fontSize(10)
      .text(items.trim().replace('카드 수수료', 'PDF 수수료'))
    pdf.end()
    await finished
    await modal
      .locator('input[type=file]')
      .setInputFiles({ name: 'statement.pdf', mimeType: 'application/pdf', buffer: Buffer.concat(chunks) })
    await Promise.race([
      modal.locator('summary').filter({ hasText: 'PDF 수수료' }).waitFor(),
      modal
        .getByRole('alert')
        .waitFor()
        .then(async () => {
          throw Error(await modal.getByRole('alert').innerText())
        }),
    ])

    const xml =
      '<worksheet><sheetData>' +
      items
        .trim()
        .replace('카드 수수료', 'Excel 수수료')
        .split('\r\n')
        .map(
          (line, i) =>
            '<row>' +
            line
              .split(',')
              .map(
                (v, j) =>
                  '<c t="inlineStr" r="' +
                  String.fromCharCode(65 + j) +
                  (i + 1) +
                  '"><is><t>' +
                  v +
                  '</t></is></c>',
              )
              .join('') +
            '</row>',
        )
        .join('') +
      '</sheetData></worksheet>'
    await modal.locator('input[type=file]').setInputFiles({
      name: 'statement.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from(zipSync({ 'xl/worksheets/sheet1.xml': strToU8(xml) })),
    })
    await modal.locator('summary').filter({ hasText: 'Excel 수수료' }).waitFor()
    await modal
      .locator('input[type=file]')
      .setInputFiles({ name: 'invalid.csv', mimeType: 'text/csv', buffer: Buffer.from('bad') })
    await modal.getByRole('alert').waitFor()
    await modal
      .locator('input[type=file]')
      .setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(items) })
    await modal.getByText(/청구 항목 1건/).waitFor()
    await modal.getByLabel('명세서 상태').selectOption('confirmed')
    await modal.getByLabel('카드사 확정 청구액').fill('3000')
    await modal.getByRole('checkbox').check()
    await modal.getByRole('button', { name: '명세서 저장' }).click()
    await page
      .getByText('총 확정 청구액', { exact: true })
      .locator('..')
      .getByText('3,000원', { exact: true })
      .waitFor()
    await page.getByRole('button', { name: '납부 현황', exact: true }).click()
    await page.getByRole('button', { name: '납부 연결', exact: true }).click()
    await modal.getByLabel('출금 계좌').selectOption('bank')
    await modal.getByLabel('확인 근거').fill('브라우저 테스트')
    await modal.getByLabel('연결 금액', { exact: true }).fill('2000')
    await modal.getByRole('button', { name: '확인 후 납부 기록' }).click()
    await page.locator('.iv-summary').getByText('1,000원', { exact: true }).waitFor()
    await page.reload()
    await page.locator('.iv-summary').getByText('2,000원', { exact: true }).waitFor()
    await page.getByRole('button', { name: '납부 연결', exact: true }).click()
    await modal.getByRole('button', { name: '명세서 연결 해제' }).click()
    await page.locator('.iv-summary').getByText('0원', { exact: true }).waitFor()
    await page.getByRole('button', { name: '납부 연결', exact: true }).click()
    await modal.getByRole('button', { name: '확인 후 연결' }).click()
    await page.locator('.iv-summary').getByText('1,000원', { exact: true }).waitFor()
    await page.getByRole('button', { name: '청구 분석', exact: true }).click()
    await page.getByRole('button', { name: '상세 분석 보기' }).click()
    await page.getByRole('columnheader', { name: '납부율' }).waitFor()
    await page.getByRole('button', { name: 'AI에게 자세히 질문하기' }).click()
    await page.getByRole('dialog').getByText('AI 금융 비서', { exact: true }).waitFor()
    await page.getByRole('button', { name: '닫기', exact: true }).click()
    await page.getByRole('button', { name: '명세서 관리', exact: true }).click()
    await page.getByRole('link', { name: '명세서 상세 보기' }).click()
    await page.getByRole('heading', { name: '청구 항목 대조' }).waitFor()
    await page.getByLabel('청구 유형').selectOption('수수료·기타')
    await page.getByRole('cell', { name: '카드 수수료' }).waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('asset-management:demo:v1')))
    assert.equal(stored.cardPayments.length, 1)
    assert.equal(stored.purchases.filter((p) => p.status === 'approved').length, 5)
    assert.deepEqual(errors, [])
    console.log(
      'Passed estimated and confirmed statements, import validation, partial settlement, unlink/relink, analysis, assistant, detail and mobile.',
    )
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
