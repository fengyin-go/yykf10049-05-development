import type { EntryRow } from '@/data/types'

export const MODULE = 'preserve'
export const ENTITY = '保存条件'
export const NAME = '保存条件'
export const OPERATION_TERM = "条件确认"
export const FIELDS = ["条件编号", "温度范围", "湿度范围", "适用样品", "生效时间", "失效时间", "负责人", "附注"]
export const REQUIRED_FIELDS = ["条件编号", "温度范围", "湿度范围", "生效时间"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"条件确认": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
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
