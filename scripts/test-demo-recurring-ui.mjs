import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const origin = process.env.PREVIEW_ORIGIN || 'http://127.0.0.1:3143'
const browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || 'msedge'})
try {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(origin + '/demo')
  await page.locator('.home-budget-value').waitFor()
  const month = await page.evaluate(() => {
    const key = 'asset-management:demo:v1'
    const data = JSON.parse(localStorage.getItem(key))
    const item = data.recurring.find(p => p.purchaseId)
    const purchase = data.purchases.find(p => p.id === item.purchaseId)
    data.recurring = [{ ...item, name: '교통 정기권', amount: 2800 }]
    data.purchases = [{ ...purchase, amount: 2800, status: 'pending' }]
    data.categories = [{ id: purchase.categoryId, name: '교통', budget: 10000 }]
    localStorage.setItem(key, JSON.stringify(data))
    return item.due.slice(0,7)
  })
  await page.reload()
  await page.getByText('7,200원', { exact: true }).waitFor()
  await page.getByRole('link', {name: '교통 정기권', exact: true}).click()
  assert.equal(new URL(page.url()).searchParams.get('month'), month)
  const detail = page.getByRole('region', { name: '결제 상세' })
  await detail.getByRole('heading', {name: '교통 정기권'}).waitFor()
  assert.match(await detail.innerText(), /미결제/)
  assert.equal(await page.locator('.home-budget-value').innerText(), '7,200원')
  const review = await context.newPage()
  await review.goto(origin + '/transactions?mode=demo&tab=review')
  await review.getByRole('button', {name: '승인', exact: true}).click()
  await review.getByText('1건을 확정했습니다.').waitFor()
  await review.close()
  await detail.getByText(/연결된 거래가 확정/).waitFor()
  assert.equal(await page.locator('.home-budget-value').innerText(), '7,200원')
  await page.getByRole('link', {name:'금융 현황으로'}).click()
  await page.getByText('이번 달에 남은 정기 결제가 없습니다.').waitFor()
  assert.equal(await page.locator('.home-budget-value').innerText(), '7,200원')
  await page.setViewportSize({width:390, height:844})
  await page.getByRole('link', {name:/정기 결제/}).filter({hasText:'정기 결제'}).first().click()
  assert.equal(new URL(page.url()).searchParams.get('mode'),'demo')
  await page.getByRole('link', {name:/교통 정기권/}).click()
  await detail.getByText(/연결된 거래가 확정/).waitFor()
  console.log('Passed demo recurring links and remaining budget before and after purchase approval.')
} finally {
  await browser.close()
}
