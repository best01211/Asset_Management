import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const resolve = createRequire(import.meta.url).resolve
const { chromium } = await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE || 'playwright')).href).then((m) => m.default || m)

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(60000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const origin = process.env.PREVIEW_ORIGIN || 'http://127.0.0.1:3139'
  await page.goto(origin + '/card-benefits?mode=demo', { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.evaluate(() => localStorage.clear())
  await page.reload({ waitUntil: 'domcontentloaded' })

  // First tab: the card to use at each place, then one payment by the merchant's name alone.
  await page.getByText(/최근 3개월 동안 안 간 곳의 혜택/).click()
  const store = page.getByRole('region', { name: '어디서 어떤 카드를 쓸까요?' }).getByRole('listitem').filter({ hasText: 'CU·GS25·이마트24' })
  assert.match(await store.innerText(), /온라인 쇼핑 카드[\s\S]*건당 1,000원[\s\S]*10,000원 이상 · 월 5번 중 5번/)
  await page.getByLabel('가게 이름').fill('gs 25')
  await page.getByLabel('결제 금액 (원)').fill('12000')
  await page.getByRole('button', { name: '보유 카드 비교' }).click()
  const picks = page.getByRole('list', { name: '카드 추천 결과' }).getByRole('listitem')
  await picks.first().getByText('온라인 쇼핑 카드').waitFor()
  assert.match(await picks.first().innerText(), /편의점[\s\S]*1,000원/)

  await page.getByRole('button', { name: '혜택 현황' }).click()
  // Sample card: prior 420,000 → tier 1 (cap 10,000); food 640 + transport 5,000 (rule cap) + base 1,130.
  const summary = page.getByText('이번 달 예상 혜택', { exact: true }).locator('..')
  await summary.getByText('6,770원', { exact: true }).waitFor()
  await page.getByText('교통 할인 10% · 한도 적용').waitFor()

  await page.getByRole('button', { name: '어디서 쓸까' }).click()
  await page.getByLabel('가게 이름').fill('')
  await page.getByLabel('업종', { exact: true }).selectOption({ label: '외식' })
  await page.getByLabel('결제 금액 (원)').fill('20000')
  await page.getByRole('button', { name: '보유 카드 비교' }).click()
  await picks.first().getByText('생활비 신용카드').waitFor()
  assert.match(await picks.first().innerText(), /1,000원/)

  await page.getByRole('button', { name: '혜택 현황' }).click()
  await page.getByRole('button', { name: /카드사 실적 입력/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('카드사 인정 실적 (원)').fill('650000')
  await dialog.getByLabel('확인 출처').fill('카드사 앱')
  await dialog.getByRole('button', { name: '실적 저장' }).click()
  await page.getByText('카드사 인정 실적을 저장했습니다.').waitFor()
  await page.getByRole('complementary').getByText('20,000원', { exact: true }).waitFor()

  await page.getByRole('button', { name: '약관 관리' }).click()
  await page.getByRole('button', { name: '새 버전 작성' }).last().click()
  await dialog.getByLabel('혜택률 (%)').fill('1.5')
  await dialog.getByRole('button', { name: '약관 버전 저장' }).click()
  await page.getByText('약관 새 버전(v2)을 저장했습니다.').waitFor()
  await page.getByRole('listitem').filter({ hasText: '전 가맹점 적립' }).getByText('1.5%', { exact: true }).waitFor()

  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  assert.deepEqual(errors, [])
  console.log('card benefits UI ok')
} finally {
  await browser.close()
}
