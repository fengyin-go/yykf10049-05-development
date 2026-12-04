/**
 * 温湿核验回执领域引擎（纯函数，不依赖浏览器与持久化）。
 *
 * 规则要点：
 * - 保存条件按「实际测量时刻」匹配，同一时刻只能落到一个有效范围；
 *   范围窗口为 [生效时间, 失效时间)，切换时刻正好归入新范围。
 * - 读数按自带单位解析（温度 ℃、湿度 %），与对应时刻的有效范围比对。
 * - 超界是已确认的事实，补录或复核都不能把它改成合规；未复核读数同样阻断最终接收。
 * - 迟到读数（录入时间晚于交接时间）未核定时，只允许临时收货进待检区或暂缓由交接人保管。
 * - 只有依据齐全（适用范围齐备、读数全部复核且合规）才允许最终接收。
 */
import type { EntryRow } from '@/data/types'

export type MetricVerdict = '合规' | '超界' | '无法判定'
export type ReceiptVerdict = '合规' | '超界' | '待核定' | '缺证'
export type Custody = '待检区' | '交接人保管'

export interface ParsedLimit {
  min: number
  max: number
  unit: string
}

export interface RangeApplicability {
  range: EntryRow
  条件编号: string
  温度: ParsedLimit
  湿度: ParsedLimit
  生效时间: string
  失效时间: string
}

export interface MetricJudge {
  原始读数: string
  数值: number | null
  单位: string
  判定: MetricVerdict
  说明: string
}

export interface ReadingJudgement {
  读数记录: string
  测量时刻: string
  录入时刻: string
  迟到: boolean
  已复核: boolean
  适用条件编号: string | null
  温度: MetricJudge
  湿度: MetricJudge
  阻断最终接收: boolean
  说明: string
}

export interface MissingCondition {
  类型: '保存条件'
  样品编号: string
  适用时刻: string
  缺失说明: string
}

export interface SourceRef {
  模块: string
  编号: string
}

export interface HandoffReceipt {
  回执编号: string
  版本: number
  流转编号: string
  样品编号: string
  交接时间: string
  交接人员: string
  /** 交接时刻唯一适用的保存条件；缺证时为 null。 */
  适用条件: RangeApplicability | null
  读数判定: ReadingJudgement[]
  核验结论: ReceiptVerdict
  临时收货: '是' | '否'
  处置去向: Custody | ''
  最终接收: '允许' | '不允许'
  缺证: MissingCondition[]
  原记录回查: SourceRef[]
  输入指纹: string
  /** 只覆盖交接申请、读数与保存条件本身：依据一变就与历史回执不同，与处置选择无关。 */
  依据指纹: string
  签发时间: string
  说明: string[]
}

export interface ReceiptInput {
  chain: EntryRow
  readings: EntryRow[]
  ranges: EntryRow[]
  /** 现场是否有可供实物暂存的地方。 */
  可暂存: boolean
  /** 本次签出是否确认临时收货（由交接动作传入，默认按现场条件建议）。 */
  确认临时收货?: boolean
  /** 本次签出是否确认暂缓、仍由交接人保管。 */
  确认暂缓?: boolean
  既有回执?: HandoffReceipt[]
}

const TEMPERATURE_UNIT = '℃'
const HUMIDITY_UNIT = '%'

/** 解析 "YYYY-MM-DD HH:mm" / ISO / 日期字符串为毫秒时间戳。 */
export function parseInstant(text: string): number {
  const normalized = String(text ?? '').trim().replace(/\//g, '-')
  if (!normalized) return Number.NaN
  const iso = normalized.length === 10 ? `${normalized}T00:00:00` : normalized.replace(' ', 'T')
  const time = new Date(iso).getTime()
  if (Number.isNaN(time)) {
    throw new Error(`无法识别的时间：${text}`)
  }
  return time
}

export function formatStamp(time: number = Date.now()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  const date = new Date(time)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function parseNumberWithUnit(text: string): { value: number | null; unit: string } {
  const matched = String(text ?? '').match(/(-?\d+(?:\.\d+)?)\s*(℃|°C|°F|F|%RH|RH|%)?/)
  if (!matched) return { value: null, unit: '' }
  const rawUnit = matched[2] ?? ''
  const unit =
    rawUnit === '°C' ? TEMPERATURE_UNIT : rawUnit === 'F' || rawUnit === '°F' ? '°F'
      : rawUnit === 'RH' ? HUMIDITY_UNIT : rawUnit
  return { value: Number(matched[1]), unit }
}

/** 解析 "2~8℃"、"45%~75%" 一类范围文本。 */
export function parseLimit(text: string, kind: '温度' | '湿度'): ParsedLimit {
  const raw = String(text ?? '').trim()
  const numbers = raw.match(/-?\d+(?:\.\d+)?/g)
  if (!numbers || numbers.length === 0) {
    throw new Error(`${kind}范围无法解析：${raw || '空值'}`)
  }
  const min = Number(numbers[0])
  const max = Number(numbers[numbers.length > 1 ? 1 : 0])
  const unit = kind === '温度' ? TEMPERATURE_UNIT : HUMIDITY_UNIT
  if (Number.isNaN(min) || Number.isNaN(max) || min > max) {
    throw new Error(`${kind}范围上下限不合法：${raw}`)
  }
  return { min, max, unit }
}

function specimenMatches(range: EntryRow, specimen: string): boolean {
  const targets = String(range.适用样品 ?? '')
    .split(/[,，、;；\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
  return targets.includes(specimen)
}

/**
 * 取某样品在指定时刻唯一适用的保存条件。
 * 窗口为 [生效时间, 失效时间)：切换时刻整分整秒归入新范围，保证同一时刻只有一个有效范围。
 */
export function applicableRangeAt(ranges: EntryRow[], specimen: string, at: number): RangeApplicability | null {
  const hits = ranges.filter((range) => {
    if (range.status !== '已确认' || !specimenMatches(range, specimen)) return false
    const start = parseInstant(String(range.生效时间 ?? ''))
    const endText = String(range.失效时间 ?? '').trim()
    const end = endText ? parseInstant(endText) : Number.POSITIVE_INFINITY
    return at >= start && at < end
  })
  if (hits.length > 1) {
    const ids = hits.map((row) => row.条件编号).join('、')
    throw new Error(`同一时刻 ${formatStamp(at)} 落到多个有效保存条件：${ids}`)
  }
  const range = hits[0]
  if (!range) return null
  return {
    range,
    条件编号: String(range.条件编号),
    温度: parseLimit(String(range.温度范围), '温度'),
    湿度: parseLimit(String(range.湿度范围), '湿度'),
    生效时间: String(range.生效时间 ?? ''),
    失效时间: String(range.失效时间 ?? ''),
  }
}

function judgeMetric(raw: string, limit: ParsedLimit | null, kind: '温度' | '湿度'): MetricJudge {
  const { value, unit } = parseNumberWithUnit(raw)
  if (value === null) {
    return { 原始读数: raw, 数值: null, 单位: unit, 判定: '无法判定', 说明: `${kind}读数缺少可解析数值` }
  }
  if (!limit) {
    return { 原始读数: raw, 数值: value, 单位: unit, 判定: '无法判定', 说明: '该时刻没有适用保存条件' }
  }
  const expectedUnit = kind === '温度' ? TEMPERATURE_UNIT : HUMIDITY_UNIT
  if (unit && unit !== expectedUnit) {
    return { 原始读数: raw, 数值: value, 单位: unit, 判定: '无法判定', 说明: `读数单位 ${unit} 与${kind}范围单位 ${expectedUnit} 不一致` }
  }
  const inside = value >= limit.min && value <= limit.max
  return {
    原始读数: raw,
    数值: value,
    单位: unit || expectedUnit,
    判定: inside ? '合规' : '超界',
    说明: inside
      ? `${value}${expectedUnit} 落在 ${limit.min}~${limit.max}${limit.unit} 内`
      : `${value}${expectedUnit} 超出 ${limit.min}~${limit.max}${limit.unit}`,
  }
}

/** 简单稳定指纹：同一批依据重复签出时沿用原回执，不产生重复版本。 */
export function fingerprint(payload: unknown): string {
  const text = JSON.stringify(payload)
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) & 0xffffffff
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function describeMissing(sample: string, stamp: string): MissingCondition {
  return {
    类型: '保存条件',
    样品编号: sample,
    适用时刻: stamp,
    缺失说明: `缺 ${stamp} 适用样品 ${sample} 的温湿保存条件（温度范围与湿度范围）`,
  }
}

/**
 * 依据一份交接申请及其全部读数、保存条件构建温湿核验回执。
 * 不修改任何入参，结论完全由输入决定，便于并发下重复调用与历史核对。
 */
export function buildHandoffReceipt(input: ReceiptInput): HandoffReceipt {
  const { chain, readings, ranges, 可暂存 } = input
  const sample = String(chain.样品编号 ?? '')
  const handoffAt = parseInstant(String(chain.交接时间 ?? ''))
  const handoffStamp = formatStamp(handoffAt)
  const missing: MissingCondition[] = []
  const notes: string[] = []

  const handoffRange = applicableRangeAt(ranges, sample, handoffAt)
  if (!handoffRange) {
    missing.push(describeMissing(sample, handoffStamp))
    notes.push(`交接时刻 ${handoffStamp} 没有适用保存条件，流转链条应退回补证`)
  }

  const ordered = [...readings].sort(
    (a, b) => parseInstant(String(a.记录时间 ?? '')) - parseInstant(String(b.记录时间 ?? '')),
  )

  const judgements: ReadingJudgement[] = ordered.map((row) => {
    const measuredAt = parseInstant(String(row.记录时间 ?? ''))
    const enteredAt = parseInstant(String(row.录入时间 ?? row.记录时间 ?? ''))
    const measuredStamp = formatStamp(measuredAt)
    const applicability = applicableRangeAt(ranges, sample, measuredAt)
    if (!applicability) {
      missing.push(describeMissing(sample, measuredStamp))
    }
    const late = enteredAt > handoffAt
    const reviewed = row.status === '已确认'
    const temperature = judgeMetric(String(row.温度读数 ?? ''), applicability?.温度 ?? null, '温度')
    const humidity = judgeMetric(String(row.湿度读数 ?? ''), applicability?.湿度 ?? null, '湿度')
    const outOfRange = temperature.判定 === '超界' || humidity.判定 === '超界'
    const unjudgeable = temperature.判定 === '无法判定' || humidity.判定 === '无法判定'
    const blocking = !applicability || outOfRange || unjudgeable || !reviewed
    const parts: string[] = []
    if (late) parts.push('读数迟到')
    if (!reviewed) parts.push('尚未复核')
    if (outOfRange) parts.push('超界事实已记录，补录不能改为合规')
    if (!applicability) parts.push('无适用范围')
    return {
      读数记录: `env_cond#${row.id}`,
      测量时刻: measuredStamp,
      录入时刻: formatStamp(enteredAt),
      迟到: late,
      已复核: reviewed,
      适用条件编号: applicability?.条件编号 ?? null,
      温度: temperature,
      湿度: humidity,
      阻断最终接收: blocking,
      说明: parts.join('；') || '读数合规且已复核',
    }
  })

  const verdict: ReceiptVerdict = missing.length
    ? '缺证'
    : judgements.some((item) => item.温度.判定 === '超界' || item.湿度.判定 === '超界')
      ? '超界'
      : judgements.some((item) => !item.已复核 || item.温度.判定 === '无法判定' || item.湿度.判定 === '无法判定')
        ? '待核定'
        : '合规'

  const finalAllowed = verdict === '合规' && judgements.length > 0 && judgements.every((item) => !item.阻断最终接收)
  if (!finalAllowed) {
    if (verdict === '缺证') notes.push('依据缺少适用保存条件，不允许最终接收')
    if (verdict === '超界') notes.push('存在超界读数，不允许最终接收')
    if (verdict === '待核定') notes.push('存在未复核或无法判定的读数，依据不齐全，不允许最终接收')
  }

  // 缺证时无从判断温湿是否受控，只能暂缓并退回补证；其余阻断场景按现场暂存条件决定处置。
  let tempReceive: '是' | '否' = '否'
  let custody: Custody | '' = ''
  if (verdict === '缺证') {
    tempReceive = '否'
    custody = '交接人保管'
    notes.push('缺证期间样品暂缓交接，仍由交接人保管')
  } else if (verdict === '超界' || verdict === '待核定') {
    if (可暂存) {
      tempReceive = '是'
      custody = '待检区'
      notes.push('现场具备暂存条件，可临时收货移入待检区，核定完成前禁止最终接收')
    } else {
      tempReceive = '否'
      custody = '交接人保管'
      notes.push('现场无暂存条件，暂缓交接，样品继续由交接人保管')
    }
  } else {
    notes.push('依据齐全，可签出最终接收')
  }
  if (input.确认暂缓) {
    tempReceive = '否'
    custody = '交接人保管'
  }
  if (input.确认临时收货 && 可暂存 && verdict !== '缺证') {
    tempReceive = '是'
    custody = '待检区'
  }

  const sourceRefs: SourceRef[] = [
    { 模块: 'chain', 编号: String(chain.流转编号) },
    ...ordered.map((row) => ({ 模块: 'env_cond', 编号: `env_cond#${row.id}` })),
    ...(handoffRange ? [{ 模块: 'preserve', 编号: handoffRange.条件编号 }] : []),
    ...ranges
      .filter((row) => specimenMatches(row, sample))
      .map((row) => ({ 模块: 'preserve', 编号: String(row.条件编号) })),
  ]

  const evidenceKey = {
    chain: { id: chain.id, status: chain.status, 交接时间: chain.交接时间 },
    readings: ordered.map((row) => ({
      id: row.id,
      记录时间: row.记录时间,
      录入时间: row.录入时间,
      温度读数: row.温度读数,
      湿度读数: row.湿度读数,
      status: row.status,
    })),
    ranges: ranges
      .filter((row) => specimenMatches(row, sample))
      .map((row) => ({
        id: row.id,
        条件编号: row.条件编号,
        温度范围: row.温度范围,
        湿度范围: row.湿度范围,
        生效时间: row.生效时间,
        失效时间: row.失效时间,
        status: row.status,
      })),
  }
  const evidencePrint = fingerprint(evidenceKey)
  // 指纹覆盖依据与本次签出的处置选择（而不是处置结果），不同动作路径不会撞指纹。
  const print = fingerprint({
    依据指纹: evidencePrint,
    可暂存,
    确认临时收货: input.确认临时收货 === true,
    确认暂缓: input.确认暂缓 === true,
  })
  // 每次签出递增版本号；输入指纹完全相同的重复签出由持久层按指纹复用，不产生重复回执。
  const version = (input.既有回执?.length ?? 0) + 1

  return {
    回执编号: `HR-${String(chain.流转编号)}-V${version}`,
    版本: version,
    流转编号: String(chain.流转编号),
    样品编号: sample,
    交接时间: handoffStamp,
    交接人员: String(chain.交接人员 ?? ''),
    适用条件: handoffRange,
    读数判定: judgements,
    核验结论: verdict,
    临时收货: tempReceive,
    处置去向: custody,
    最终接收: finalAllowed ? '允许' : '不允许',
    缺证: missing,
    原记录回查: sourceRefs,
    输入指纹: print,
    依据指纹: evidencePrint,
    签发时间: formatStamp(),
    说明: notes,
  }
}

export type ChainAction = '温湿核验' | '临时收货' | '暂缓交接' | '最终接收' | '退回补证' | '提交确认' | '撤回记录'

/**
 * 按最新回执与流转现状给出同一张交接申请当前可办的动作。
 * 区分「可移去待检区」与「继续由原交接人保管」两条路径。
 */
export function availableChainActions(
  chain: EntryRow,
  latest: HandoffReceipt | null,
  可暂存: boolean,
): ChainAction[] {
  if (chain.status === '已确认' || chain.status === '已撤回') {
    return chain.status === '已撤回' ? ['撤回记录'] : []
  }
  if (!latest) {
    return ['温湿核验', '提交确认', '撤回记录']
  }
  if (latest.核验结论 === '缺证' || chain.status === '退回补证') {
    return ['温湿核验', '退回补证', '撤回记录']
  }
  if (latest.最终接收 === '允许') {
    return ['最终接收', '温湿核验', '撤回记录']
  }
  const blocked: ChainAction[] = ['温湿核验']
  if (可暂存) blocked.unshift('临时收货')
  else blocked.unshift('暂缓交接')
  blocked.push('撤回记录')
  return blocked
}
