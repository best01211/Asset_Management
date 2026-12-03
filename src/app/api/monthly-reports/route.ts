import { renderFile, mime } from '@/lib/financial-report-file'
import { defaults, documentRows, normalizeClosing, templates, shiftMonth } from '@/lib/period-analysis'
import type { NextRequest } from 'next/server'
import { financeJson, financeRpcError, requireFinanceUser } from '@/lib/finance-api'
import { isBudgetMonth } from '@/lib/monthly-budget'

export const runtime = 'nodejs'

import { reportRows, type Snapshot } from '@/lib/monthly-report'

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  if (params.has('archive')) {
    const { supabase, response } = await requireFinanceUser()
    if (!supabase) return response
    const id = params.get('id')
    if (id) {
      const { data, error } = await supabase
        .from('financial_report_files')
        .select('file_data,format,period')
        .eq('id', id)
        .maybeSingle()
      if (error || !data) return financeJson({ error: 'FILE_NOT_FOUND' }, 404)
      const audit = await supabase.from('financial_report_downloads').insert({ report_id: id })
      if (audit.error) return financeJson({ error: 'REPORT_ACCESS_FAILED' }, 500)
      return new Response(Uint8Array.from(Buffer.from(data.file_data, 'base64')), {
        headers: {
          'Content-Type': mime[data.format],
          'Cache-Control': 'private, no-store',
          'Content-Disposition': 'attachment; filename="report-' + data.period + '.' + data.format + '"',
        },
      })
    }
    const period = params.get('period') ?? '',
      offset = Number(params.get('offset') || 0)
    if (!Number.isSafeInteger(offset) || offset < 0) return financeJson({ error: 'INVALID_INPUT' }, 400)
    const { data, error } = await supabase.rpc('list_financial_report_files', {
      p_period: period,
      p_format: params.get('format') || '',
      p_template: params.get('template') || '',
      p_method: params.get('method') || '',
      p_search: params.get('search') || '',
      p_history: params.get('history') === 'true',
      p_offset: offset,
    })
    return error ? financeJson({ error: 'REPORT_READ_FAILED' }, 500) : financeJson(data)
  }
  const month = params.get('month')
  const format = params.get('format') ?? 'csv'
  const rawVersion = params.get('version')
  if (
    !isBudgetMonth(month) ||
    !['csv', 'xlsx', 'pdf'].includes(format) ||
    (rawVersion !== null && (!/^[1-9]\d{0,9}$/.test(rawVersion) || Number(rawVersion) > 2147483647))
  ) {
    return financeJson({ error: 'INVALID_INPUT' }, 400)
  }
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const version = rawVersion === null ? null : Number(rawVersion)
  const { data, error } = await supabase.rpc('get_monthly_financial_closing', {
    p_month: month + '-01',
    p_version: version,
  })
  if (error) return financeRpcError(error, 'REPORT_READ_FAILED')
  const snapshot: Snapshot = version === null ? data.current : data.saved.snapshot
  const rows = reportRows(snapshot, version)
  try {
    const body = Uint8Array.from(await renderFile(month, format, rows))
    const contentType = mime[format]
    return new Response(body, {
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'private, no-store',
        'Content-Disposition': 'attachment; filename="finance-' + month + '.' + format + '"',
      },
    })
  } catch {
    return financeJson({ error: 'REPORT_GENERATION_FAILED' }, 500)
  }
}

export async function POST(request: NextRequest) {
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const b = await request.json().catch(() => null)
  if (
    !b ||
    !(isBudgetMonth(b.period) || (typeof b.period === 'string' && /^\d{4}$/.test(b.period))) ||
    !Object.hasOwn(mime, b.format) ||
    !templates.includes(b.template) ||
    !Array.isArray(b.sections) ||
    !b.sections.length ||
    b.sections.length > 8 ||
    !b.sections.every((i: number) => defaults(0).includes(i)) ||
    (b.version !== null && !(Number.isSafeInteger(b.version) && b.version > 0)) ||
    typeof b.id !== 'string' ||
    !/^[\da-f-]{36}$/i.test(b.id)
  )
    return financeJson({ error: 'INVALID_INPUT' }, 400)
  const annual = b.period.length === 4
  const source = (period: string, v: number | null) =>
    annual
      ? supabase.rpc('year_closing', { p_year: Number(period), p_version: v })
      : supabase.rpc('get_monthly_financial_closing', { p_month: period + '-01', p_version: v })
  const { data, error } = await source(b.period, b.version)
  if (error) return financeRpcError(error, 'REPORT_READ_FAILED')
  const state = normalizeClosing(data),
    snapshot = b.version ? state.saved!.snapshot : state.current
  try {
    let previous: Snapshot | undefined
    const prior = annual ? String(Number(b.period) - 1) : shiftMonth(b.period, -1)
    if ((b.sections.includes(6) || b.sections.includes(7)) && prior >= '1900') {
      const cmp = await source(prior, null)
      if (cmp.error) return financeRpcError(cmp.error, 'REPORT_READ_FAILED')
      previous = normalizeClosing(cmp.data).current
    }
    const rows = documentRows(b.period, snapshot, b.version, b.sections, previous)
    if (JSON.stringify(rows) !== JSON.stringify(b.preview))
      return financeJson({ error: 'REPORT_PREVIEW_CHANGED' }, 409)
    const bytes = await renderFile(b.period + ' ' + b.template, b.format, rows)
    const insert = await supabase.from('financial_report_files').insert({
      id: b.id,
      period: b.period,
      template: b.template,
      version: b.version,
      format: b.format,
      sections: b.sections,
      data_as_of: b.version ? state.saved!.created_at : new Date().toISOString(),
      rows,
      file_data: bytes.toString('base64'),
    })
    if (insert.error && insert.error.code !== '23505') return financeJson({ error: 'FILE_STORE_FAILED' }, 500)
    return financeJson({ id: b.id })
  } catch {
    return financeJson({ error: 'REPORT_GENERATION_FAILED' }, 500)
  }
}
