// Terms of cards whose published conditions were read and written out by hand, so registering them is a check and
// one click. Categories are named, not ids, because every user has their own; names that do not exist are skipped.
import type { BenefitRule, BenefitTier } from './card-benefits'

type PresetRule = Omit<BenefitRule, 'category_ids'> & { categories?: string[] }
export type CardPreset = {
  id: string
  name: string
  match: (card: { name: string; kind?: 'check' | 'credit' }) => boolean
  source: string
  url: string
  annual_fee: string | null
  tiers: BenefitTier[]
  rules: PresetRule[]
  notes: string[]
}

const rate = (label: string, percent: number, extra: Partial<PresetRule> = {}): PresetRule => ({ label, rate_bps: Math.round(percent * 100), min_purchase: '0', cap: null, ...extra })
const flat = (label: string, amount: number, min: number, extra: Partial<PresetRule> = {}): PresetRule => ({ label, rate_bps: 0, flat: String(amount), min_purchase: String(min), cap: null, ...extra })

const telecom = ['KT', 'SKT/SK텔레콤', 'LG U+/LG유플러스/엘지유플러스']
const transit = { categories: ['대중교통'], merchants: ['교통비/후불교통/교통카드'], except: ['고속버스', '시외버스 예약/버스 예약', '티머니'] }
const snacks = ['매점', '스낵', '간식', '팝콘']
const daily = { per_day: 1, per_month: 5 }

export const cardPresets: CardPreset[] = [
  {
    id: 'shinhan-heyyoung-check',
    name: '신한카드 Hey Young 체크',
    match: (c) => /hey\s*young|헤이\s*영/i.test(c.name) && c.kind !== 'credit',
    source: '신한카드 공식 안내 (2025.04.08 심의, 2026-12-29 확인)',
    url: 'https://www.shinhancard.com/pconts/html/card/apply/check/1196867_2206.html',
    annual_fee: '0',
    tiers: [
      { min_prior: '200000', cap: '5000' },
      { min_prior: '500000', cap: '10000' },
      { min_prior: '800000', cap: '20000' },
      { min_prior: '1000000', cap: '30000' },
    ],
    rules: [
      rate('대중교통', 5, { ...transit, cap: '3000' }),
      flat('이동통신 자동납부', 2000, 50000, { merchants: telecom, per_month: 1 }),
      flat('CGV 영화', 5000, 20000, { merchants: ['CGV'], except: snacks, per_month: 1 }),
      flat('편의점', 1000, 10000, { merchants: ['GS25', 'CU/씨유', '이마트24'], ...daily }),
      flat('카페', 1000, 10000, {
        merchants: ['스타벅스', '투썸플레이스/투썸', '이디야', '폴바셋', '메가MGC커피/메가커피', '빽다방', '커피빈', '엔제리너스/엔젤리너스'], ...daily,
      }),
      flat('패스트푸드', 1000, 10000, { merchants: ['KFC', '크리스피크림도넛/크리스피크림', '배스킨라빈스/베스킨라빈스'], ...daily }),
      flat('배달앱', 1000, 10000, { merchants: ['땡겨요'], ...daily }),
      flat('생활 가맹점', 1000, 10000, { merchants: ['올리브영', '다이소'], ...daily }),
      flat('OTT', 1000, 10000, { merchants: ['넷플릭스', '디즈니플러스/디즈니+', '티빙'], ...daily }),
      flat('온라인 쇼핑', 1000, 20000, { merchants: ['쿠팡', '무신사', '지그재그', '에이블리', 'KREAM/크림 주식회사'], ...daily }),
      rate('해외 결제', 1.2, { overseas_only: true, min_prior: '0', outside_cap: true, exclude_installment: true }),
    ],
    notes: [
      '간편결제 1% 캐시백(SOL페이·삼성페이·헤이영페이, 건당 2만원 이상, 월 5천원까지): 어떤 방법으로 결제했는지 장부에 없어 뺐어요.',
      '백화점·할인점 안에 있는 매장은 혜택이 없어요. 장부로는 구분할 수 없어 혜택이 있는 것으로 계산해요.',
      '넷플릭스 같은 OTT는 공식 홈페이지 정기결제만, 편의점·패스트푸드·다이소는 매장 결제만 혜택이 있어요.',
      '새로 발급받은 카드는 등록한 달의 다음 달 말까지 실적 20만원 구간을 적용해요. 카드사 실적 입력에 200,000원을 넣으면 반영돼요.',
      '후불교통 금액은 두 달 전 이용 금액이 지난달 실적에 들어가요.',
      '해외 ATM 인출 1건당 3달러 캐시백은 결제가 아니라서 뺐어요.',
    ],
  },
  {
    id: 'shinhan-tomorrow-simple',
    name: '국민내일배움 신한카드 Simple',
    match: (c) => /내일배움/.test(c.name) && c.kind !== 'check' && !/국민\)|kb|농협|nh/i.test(c.name),
    source: '신한카드 공식 안내 (2023.03.24 심의, 2026-12-29 확인)',
    url: 'https://www.shinhancard.com/pconts/html/card/apply/credit/1195348_2207.html',
    annual_fee: '5000',
    tiers: [{ min_prior: '0', cap: null }],
    rules: [
      {
        label: '잔돈 할인', rate_bps: 0, unit: '1000', min_purchase: '20000', cap: null, per_month: 10, first: true,
        categories: ['병원', '약국', '장보기'],
        merchants: [
          '다른 편의점/편의점', 'GS25', 'CU/씨유', '세븐일레븐', '이마트24', '이마트', '홈플러스', '롯데마트',
          '스타벅스', '커피빈', '던킨', '카페베네', '파리바게뜨/파리바게트', '뚜레쥬르',
        ],
        except: ['동물병원', '요양병원', '쿠팡', '컬리', '온라인', 'SSG'],
      },
      flat('영화 예매 (18,000원 이상)', 3000, 18000, { merchants: ['CGV', '메가박스'], except: snacks, min_prior: '300000', group: '영화', per_day: 1, per_month: 5, per_year: 12 }),
      flat('영화 예매 (9,000원 이상)', 1500, 9000, { merchants: ['CGV', '메가박스'], except: snacks, min_prior: '300000', group: '영화', per_day: 1, per_month: 5, per_year: 12 }),
      rate('이동통신 자동이체', 1, { merchants: telecom }),
      rate('모든 가맹점', 0.5, { exclude_installment: true }),
    ],
    notes: [
      '무이자 할부(5만원 이상, 2~3개월)로 결제하면 0.5% 캐시백이 없어요. 장부의 할부 결제는 모두 무이자로 보고 뺐어요.',
      '지방세·수도요금·선불카드 충전은 캐시백이 없어요.',
      '영화 할인은 CGV·메가박스 공식 홈페이지나 앱에서 예매할 때만 받아요.',
      '서울랜드 자유이용권 50% 할인(본인 현장 구매, 하루 1번·연 3번, 전월 30만원 이상)은 뺐어요.',
      '연회비는 첫해 5천원이고, 다음 해부터는 이용 조건을 채우면 면제예요.',
    ],
  },
  {
    id: 'kb-narasarang-check',
    name: 'KB국민 나라사랑카드(체크)',
    match: (c) => /나라사랑/.test(c.name) && /국민|kb/i.test(c.name),
    source: '카드고릴라 나라사랑체크카드 #739 (발급 종료 상품, 2026-12-29 확인)',
    url: 'https://www.card-gorilla.com/card/detail/739',
    annual_fee: '0',
    tiers: [
      { min_prior: '100000', cap: '5000' },
      { min_prior: '200000', cap: '10000' },
      { min_prior: '300000', cap: '20000' },
      { min_prior: '500000', cap: '30000' },
      { min_prior: '1000000', cap: '50000' },
    ],
    rules: [
      rate('대중교통', 20, { ...transit, cap: '10000' }),
      rate('CGV 영화', 35, { merchants: ['CGV'], except: snacks, min_purchase: '10000', max_benefit: '7000' }),
      rate('스타벅스', 20, { merchants: ['스타벅스'], min_purchase: '10000', max_benefit: '4000' }),
      rate('패밀리 레스토랑', 20, { merchants: ['아웃백', 'VIPS/빕스'], min_purchase: '30000', max_benefit: '10000' }),
      rate('놀이공원 현장 예매', 50, {
        merchants: ['에버랜드', '롯데월드'], except: [...snacks, '식당', '중국집', '음료', '사진', '인형', '기념품', '락커', '의자'],
        min_purchase: '30000', max_benefit: '25000',
      }),
      rate('교보문고', 5, { merchants: ['교보문고'], except: ['핫트랙스'], min_purchase: '20000', max_benefit: '2500' }),
      rate('홈쇼핑·오픈마켓', 5, { merchants: ['G마켓/지마켓', '옥션', 'GS홈쇼핑/GS샵', 'CJ홈쇼핑/CJ온스타일'], min_purchase: '30000', max_benefit: '2500' }),
      flat('이동통신 자동납부', 2500, 50000, { merchants: telecom, per_month: 1 }),
      flat('토익·JPT 응시료', 2000, 0, { merchants: ['토익/TOEIC', 'JPT'], per_month: 1, per_year: 6 }),
    ],
    notes: [
      '군마트(PX)와 GS25 해군마트 할인(결제 금액에 따라 5~20%)은 뺐어요.',
      '백화점·대형마트 안에 있는 스타벅스와 패밀리 레스토랑은 할인되지 않을 수 있어요.',
      '유무선 통합 청구 통신요금은 할인되지 않아요.',
      '발급이 끝난 카드라 카드사 상품 페이지 대신 카드고릴라 자료로 적었어요. KB국민카드 앱의 내 카드 혜택과 다르면 고쳐 주세요.',
    ],
  },
]

export const presetFor = (card: { name: string; kind?: 'check' | 'credit' }) => cardPresets.find((p) => p.match(card)) ?? null

/** The preset as a terms draft for one user's categories. */
export function presetDraft(p: CardPreset, categories: { id: string; name: string }[]) {
  const ids = new Map(categories.map((c) => [c.name, c.id]))
  return {
    source: p.source,
    annual_fee: p.annual_fee,
    tiers: p.tiers,
    rules: p.rules.map(({ categories: names, ...r }): BenefitRule => ({ ...r, category_ids: (names ?? []).flatMap((n) => ids.get(n) ?? []) })),
    notes: p.notes,
  }
}
