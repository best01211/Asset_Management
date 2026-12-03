import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { unzipSync, strFromU8 } from 'fflate'
const local = createRequire(import.meta.url)
const { chromium } = local(process.env.PLAYWRIGHT_MODULE || 'playwright')
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' })
try {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultNavigationTimeout(240000)
  page.setDefaultTimeout(90000)
  await page.goto(
    (process.env.PREVIEW_ORIGIN || 'http://127.0.0.1:3141') + '/monthly-reports?mode=demo&month=2024-05',
  )
  await page.evaluate(() => {
    const key = 'asset-management:demo:v1'
    localStorage.setItem(
      key,
      JSON.stringify({
        accounts: [{ id: 'card', name: '정산 카드', kind: 'credit', opening: 0 }],
        categories: [{ id: 'food', name: '식비', budget: 10000 }],
        purchases: [
          {
            id: 'p',
            accountId: 'card',
            merchant: '샘플',
            date: '2024-05-07',
            categoryId: 'food',
            amount: 3000,
            status: 'approved',
          },
        ],
        ledgerStartsOn: '2024-05-01',
        statements: [{ id: 's', card_id: 'card', billed: '3000', month: '2024-05', stage: 'confirmed' }],
      }),
    )
  })
  await page.reload()
  await page.getByRole('img', { name: '카테고리별 지출 비중' }).waitFor()
  await page.getByRole('button', { name: '결산 확정', exact: true }).click()
  await page.getByRole('button', { name: '최신 거래로 결산 확정' }).click()
  await page.getByRole('status').filter({ hasText: '버전 1' }).waitFor()
  await page.evaluate(() => {
    const k = 'asset-management:demo:v1',
      f = JSON.parse(localStorage.getItem(k))
    f.cardPayments = [
      { id: 'm', card_id: 'card', bank: 'bank', date: '2024-05-20', amount: '2000', links: { s: '2000' } },
    ]
    localStorage.setItem(k, JSON.stringify(f))
  })
  await page.reload()

  await page.getByRole('button', { name: /v1 확정 후 정산 카드 납부 금액이 2,000원 늘었습니다/ }).click()
  await page
    .getByText(/정산 카드 납부/)
    .first()
    .waitFor()
  await page.getByLabel('조회 기준').selectOption('')
  await page.getByRole('button', { name: '보고서 관리', exact: true }).click()
  async function generate(fmt) {
    await page.getByRole('button', { name: '새 보고서 생성', exact: true }).click()
    const version = await page.getByLabel('조회 기준').inputValue()
    await page.getByRole('dialog').getByText(version ? '결산 v' + version + '을 확정한 당시의 금액으로 파일을 생성합니다.' : '생성 시점의 최신 거래로 초안을 보관합니다.').waitFor()
    await page.getByRole('dialog').getByLabel('파일 형식').selectOption(fmt)
    await page.getByRole('button', { name: '파일 생성 및 보관' }).click()
    await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 60000 })
    const event = page.waitForEvent('download')
    await page.getByRole('button', { name: fmt.toUpperCase() + ' 다운로드' }).click()
    return readFile(await (await event).path())
  }
  for (const fmt of ['csv', 'xlsx', 'pdf']) {
    const bytes = await generate(fmt)
    const insight = /식비 지출은 3,000원입니다/
    if (fmt === 'csv') assert.match(bytes.toString(), insight)
    if (fmt === 'xlsx') assert.match(strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml']), insight)
    if (fmt === 'csv') assert.match(bytes.toString(), /정산 카드 납부.*2000/)
    if (fmt === 'xlsx')
      assert.match(strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml']), /정산 카드 납부.*?2000/)
    if (fmt === 'pdf') {
      const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
      const task = getDocument({ data: Uint8Array.from(bytes) }),
        pdf = await task.promise
      let content = ''
      for (let i = 1; i <= pdf.numPages; i++)
        content += (await (await pdf.getPage(i)).getTextContent()).items.map((x) => x.str).join(' ')
      assert.match(content, /정산 카드 납부\s+2000/)
      assert.match(content, insight)
      await task.destroy()
    }
  }
  await page.getByLabel('조회 기준').selectOption('1')
  assert.match((await generate('csv')).toString(), /정산 카드 납부.*"0"/)
  await page.getByRole('button', { name: '결산 분석', exact: true }).click()
  await page.getByRole('button', { name: '자산·부채', exact: true }).click()
  await page.getByRole('heading', { name: '자산·부채 기초·기말 비교' }).waitFor()
  await page.getByRole('button', { name: '기간 비교', exact: true }).click()
  await page.locator('.mr-compare').waitFor()
  assert.equal(await page.locator('.mr-compare-row').count(), 6)
  await page.getByLabel('비교 방식').selectOption('사용자 지정')
  await page.getByLabel('비교 기간').fill('2024-04')
  await page.getByRole('button', { name: '추세 차트 보기' }).click()
  await page.getByLabel('결산 주기').selectOption('연간')
  await page.getByRole('button', { name: 'AI 인사이트', exact: true }).click()
  await page.getByRole('heading', { name: '금융 결산 인사이트' }).waitFor()
  assert.match(await page.locator('.mr-stories').innerText(), /식비 지출은 3,000원/)
  const budgetUrl = await page.getByRole('link', {name:'이번 달 샘플 예산 설정 →'}).getAttribute('href')
  assert.equal(budgetUrl, '/demo/budgets')
  const budgetPage = await page.context().newPage()
  await budgetPage.goto(new URL(budgetUrl, page.url()).href)
  await budgetPage.getByRole('heading', {name:'카테고리·예산 설정', exact:true}).waitFor()
  await budgetPage.close()
  await page.getByRole('button', { name: '수입·지출', exact: true }).click()
  await page.getByRole('button', { name: '수입', exact: true }).click()
  await page.getByText('조회 기간의 확정 수입 항목이 없습니다.').waitFor()
  await page.getByRole('button', { name: '지출', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.mr-bar').first().click()
  await page
    .locator('.mr-adaptive.mr-open')
    .getByRole('link', { name: /관련 거래/ })
    .click()
  assert.match(page.url(), /year=2024/)
  assert.match(page.url(), /category=food/)
  await page.getByText('샘플', { exact: true }).first().waitFor()
  await page.goto(
    (process.env.PREVIEW_ORIGIN || 'http://127.0.0.1:3141') + '/monthly-reports?mode=demo&month=2024-05',
  )
  await page.getByRole('button', { name: '보고서 관리', exact: true }).click()
  await page.getByLabel('생성 이력 보기').check()
  await page.getByLabel('파일 형식 필터').selectOption('csv')
  await page.getByRole('button', { name: '2024-05 종합 금융 결산', exact: true }).nth(1).click()
  const oldDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'CSV 다운로드' }).click()
  assert.match(await readFile(await (await oldDownload).path(), 'utf8'), /정산 카드 납부.*2000/)
  await page.evaluate(() => {
    const key = 'asset-management:demo:v1'
    const ledger = JSON.parse(localStorage.getItem(key))
    ledger.purchases[0].amount = 1000
    localStorage.setItem(key, JSON.stringify(ledger))
  })
  await page.reload()
  const decrease = page.getByRole('button', {name: /v1 확정 후 소비가 2,000원 줄었습니다/})
  await decrease.click()
  await page.getByRole('heading', {name:'확정본과 최신 거래 비교'}).waitFor()
  console.log(
    'Passed monthly and annual UI, historical snapshot contents, CSV, XLSX and Korean PDF archives.',
  )
} finally {
  await browser.close()
}
