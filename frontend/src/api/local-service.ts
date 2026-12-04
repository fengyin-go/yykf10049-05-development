import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import { appendReceipt, findByFingerprint, latestReceipt, listReceipts } from '@/data/receipt-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import {
  buildHandoffReceipt,
  type ChainAction,
  type HandoffReceipt,
} from '@/domain/handoff-receipt'
import { rowActions, storageAvailable } from '@/domain/chain'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

const CHAIN_RECEIPT_ACTIONS: ChainAction[] = ['温湿核验', '临时收货', '暂缓交接', '最终接收', '退回补证']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  if (key === 'chain' && CHAIN_RECEIPT_ACTIONS.includes(action as ChainAction)) {
    return runChainAction(id, action as ChainAction)
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

/** 同一张交接申请当前可办的动作：由最新温湿核验回执决定。 */
export function chainRowActions(row: EntryRow): ChainAction[] {
  const latest = latestReceipt(String(row.流转编号))
  return rowActions(row, latest)
}

function findChainRow(id: number): { row: EntryRow; index: number; rows: EntryRow[] } | ActionResult {
  const rows = listRows('chain')
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的流转` }
  }
  return { row: rows[index], index, rows }
}

function readingsOf(sample: string): EntryRow[] {
  return listRows('env_cond').filter((row) => String(row.关联样品 ?? '') === sample)
}

/** 签出一张温湿核验回执；同一输入指纹重复签出时复用历史回执，保证并发下成套依据只有一份。 */
function issueReceipt(row: EntryRow, options: { 确认临时收货?: boolean; 确认暂缓?: boolean }): HandoffReceipt {
  const sample = String(row.样品编号 ?? '')
  const history = listReceipts(String(row.流转编号))
  const receipt = buildHandoffReceipt({
    chain: row,
    readings: readingsOf(sample),
    ranges: listRows('preserve'),
    可暂存: storageAvailable(row),
    既有回执: history,
    ...options,
  })
  const reused = findByFingerprint(String(row.流转编号), receipt.输入指纹)
  if (reused) return reused
  // 依据或处置选择变化时追加新版本；历史回执不可改写，已处理的超界回执仍可逐条回查。
  return appendReceipt(receipt)
}

function writeBackReceipt(rows: EntryRow[], index: number, receipt: HandoffReceipt, target: string): EntryRow[] {
  const current = rows[index]
  const next: EntryRow[] = [...rows]
  next[index] = {
    ...current,
    status: target,
    pending: target !== '已确认',
    回执编号: receipt.回执编号,
    核验结论: receipt.核验结论,
    临时收货: receipt.临时收货,
    处置去向: receipt.处置去向,
    缺证说明: receipt.缺证.map((item) => item.缺失说明).join('；'),
  }
  saveRows('chain', next)
  return next
}

function runChainAction(id: number, action: ChainAction): ActionResult {
  const located = findChainRow(id)
  if ('ok' in located) return located
  const { row, index, rows } = located

  if (row.status === '已确认') {
    return { ok: false, message: '该交接已最终接收，不能重复办理' }
  }
  if (row.status === '已撤回') {
    return { ok: false, message: '该交接已撤回' }
  }

  if (action === '退回补证') {
    const receipt = issueReceipt(row, {})
    if (receipt.核验结论 !== '缺证') {
      return { ok: false, message: `当前核验结论为「${receipt.核验结论}」，无需退回补证` }
    }
    const next = writeBackReceipt(rows, index, receipt, '退回补证')
    const updated = next[index]
    updated.abnormal = true
    saveRows('chain', next)
    return {
      ok: true,
      message: `已退回补证：${receipt.缺证.map((item) => item.缺失说明).join('；')}；原记录仍可回查，补齐保存条件后原申请可继续处理`,
    }
  }

  if (action === '最终接收') {
    const receipt = issueReceipt(row, {})
    if (receipt.核验结论 === '缺证') {
      writeBackReceipt(rows, index, receipt, '退回补证')
      return { ok: false, message: `依据缺少保存条件，已退回补证：${receipt.缺证.map((item) => item.缺失说明).join('；')}` }
    }
    if (receipt.最终接收 !== '允许') {
      const why = receipt.读数判定
        .filter((item) => item.阻断最终接收)
        .map((item) => `${item.读数记录}（${item.说明}）`)
        .join('；')
      writeBackReceipt(rows, index, receipt, row.status)
      return { ok: false, message: `依据不齐全，不允许最终接收：${why || receipt.说明.join('；')}` }
    }
    // 成套依据校验：最新回执的依据指纹必须与当前数据一致，防止接收与迟到读数并发提交时漏判。
    const live = issueReceipt(row, {})
    if (live.依据指纹 !== receipt.依据指纹) {
      writeBackReceipt(rows, index, live, row.status)
      return { ok: false, message: '检测到并发提交的新读数或保存条件变更，请凭成套依据重新签出温湿核验回执' }
    }
    writeBackReceipt(rows, index, receipt, '已确认')
    return { ok: true, message: `依据齐全，已最终接收样品 ${receipt.样品编号}，回执 ${receipt.回执编号}` }
  }

  if (action === '临时收货') {
    if (!storageAvailable(row)) {
      return { ok: false, message: '现场没有可供实物暂存的地方，不能临时收货，请选择暂缓交接' }
    }
    const receipt = issueReceipt(row, { 确认临时收货: true })
    if (receipt.核验结论 === '缺证') {
      writeBackReceipt(rows, index, receipt, '退回补证')
      return { ok: false, message: `缺少适用保存条件，不能临时收货，已退回补证：${receipt.缺证.map((item) => item.缺失说明).join('；')}` }
    }
    if (receipt.最终接收 === '允许') {
      return { ok: false, message: '依据已齐全，请直接办理最终接收，无需临时收货' }
    }
    writeBackReceipt(rows, index, receipt, '待确认')
    return { ok: true, message: `已临时收货，样品移入待检区（回执 ${receipt.回执编号}）；核定完成前禁止最终接收` }
  }

  if (action === '暂缓交接') {
    const receipt = issueReceipt(row, { 确认暂缓: true })
    if (receipt.核验结论 === '缺证') {
      writeBackReceipt(rows, index, receipt, '退回补证')
      return { ok: true, message: `缺少适用保存条件，已退回补证，样品继续由交接人 ${receipt.交接人员} 保管` }
    }
    if (receipt.最终接收 === '允许') {
      return { ok: false, message: '依据已齐全，请直接办理最终接收' }
    }
    writeBackReceipt(rows, index, receipt, '待确认')
    return { ok: true, message: `已暂缓交接，样品继续由交接人 ${receipt.交接人员} 保管（回执 ${receipt.回执编号}）` }
  }

  // 温湿核验：只签出回执并同步流转待办，不改实物保管责任。
  const receipt = issueReceipt(row, {})
  const target = receipt.核验结论 === '缺证' ? '退回补证' : '待确认'
  const nextRows = writeBackReceipt(rows, index, receipt, target)
  if (target === '退回补证') {
    nextRows[index].abnormal = true
    saveRows('chain', nextRows)
  }
  const tail =
    receipt.核验结论 === '缺证'
      ? `；缺证：${receipt.缺证.map((item) => item.缺失说明).join('；')}`
      : receipt.最终接收 === '允许'
        ? '；依据齐全，可办最终接收'
        : `；建议处置：${receipt.处置去向 === '待检区' ? '临时收货进待检区' : '暂缓并由交接人保管'}`
  return { ok: true, message: `已签出温湿核验回执 ${receipt.回执编号}，结论「${receipt.核验结论}」${tail}` }
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
