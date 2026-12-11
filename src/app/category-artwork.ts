export function categoryArtwork(name: string): string {
  if (/식비|식사|음식|외식|카페|커피|배달/.test(name)) return 'food'
  if (/고정|정기|구독|통신|공과/.test(name)) return 'fixed'
  if (/교통|차량|주유/.test(name)) return 'transport'
  if (/쇼핑|꾸밈|의류|미용/.test(name)) return 'shopping'
  if (/생활|주거|마트|편의/.test(name)) return 'living'
  if (/여가|문화|취미/.test(name)) return 'leisure'
  if (/여행/.test(name)) return 'travel'
  if (/자기개발|교육|학습/.test(name)) return 'education'
  if (/의료|건강|병원/.test(name)) return 'health'
  if (/선물|경조/.test(name)) return 'gift'
  if (/금융|세금|보험/.test(name)) return 'finance'
  return 'other'
}
