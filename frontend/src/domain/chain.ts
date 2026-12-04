import type { EntryRow } from '@/data/types'
import { availableChainActions, type ChainAction, type HandoffReceipt } from './handoff-receipt'

export const MODULE = 'chain'
export const ENTITY = '流转'
export const NAME = '流转链条'
export const OPERATION_TERM = "流转确认"
export const FIELDS = [
  "流转编号",
  "样品编号",
  "交接人员",
  "交接时间",
  "现场暂存条件",
  "回执编号",
  "核验结论",
  "临时收货",
  "处置去向",
  "缺证说明",
  "负责人",
  "附注",
]
export const REQUIRED_FIELDS = ["流转编号", "样品编号", "交接人员", "交接时间"]
export const STATUS_ORDER = ["草稿", "待确认", "退回补证", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {
  温湿核验: "待确认",
  临时收货: "待确认",
  暂缓交接: "待确认",
  最终接收: "已确认",
  退回补证: "退回补证",
  流转确认: "已确认",
  提交确认: "待确认",
  撤回记录: "已撤回",
}
// 由温湿核验链路写回的字段，登记交接申请时不手填。
export const MANAGED_FIELDS = ["回执编号", "核验结论", "临时收货", "处置去向", "缺证说明"]

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/** 现场暂存条件的可选值：决定缺依据时能否临时收货进待检区。 */
export function storageAvailable(row: EntryRow): boolean {
  return String(row.现场暂存条件 ?? '').trim() === '可暂存'
}

/** 每行可办动作不同：依据温湿核验回执区分待检区与交接人保管两条路径。 */
export function rowActions(row: EntryRow, latest: HandoffReceipt | null): ChainAction[] {
  return availableChainActions(row, latest, storageAvailable(row))
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
