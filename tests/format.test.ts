import { expect, test } from 'claude-code/testing'

import { indexWidthFor, padStartCells, timeLabel } from '../hooks/register'

// 时间标签的三段规则：1 小时内相对时间，同日绝对时分，更早月-日。
test('一分钟内显示“刚刚”', () => {
  expect(timeLabel(30_000, 30_000 + 59_000)).toBe('刚刚')
})

test('一小时内显示分钟数', () => {
  // at 用正数毫秒：0 是“未知时间”哨兵，不显示标签。
  expect(timeLabel(1, 60_001)).toBe('1m')
  expect(timeLabel(1, 1 + 5 * 60_000)).toBe('5m')
  expect(timeLabel(1, 1 + 60 * 60_000 - 1)).toBe('59m')
})

test('超过一小时的同日输入显示时分', () => {
  // 本地时区构造：今天 08:05 敲的，现在 14:30——显示 "08:05"。
  const at = new Date(2026, 11, 11, 8, 5).getTime()
  const now = new Date(2026, 11, 11, 14, 30).getTime()
  expect(timeLabel(at, now)).toBe('08:05')
})

test('非今天的输入显示月-日', () => {
  const at = new Date(2026, 11, 10, 9, 30).getTime()
  const now = new Date(2026, 11, 11, 14, 30).getTime()
  expect(timeLabel(at, now)).toBe('12-10')
})

test('未知时间和时钟偏差（未来时刻）不显示标签', () => {
  expect(timeLabel(0, 60 * 60_000 + 1)).toBe('')
  expect(timeLabel(0, 61 * 60_000)).toBe('')
  expect(timeLabel(0, 10_000)).toBe('')
  expect(timeLabel(20_000, 10_000)).toBe('')
})

// 时间标签右对齐：最长 "13:44"/"12-10" 占 5 列，"刚刚"占 4 列。
test('padStartCells 把短标签右对齐', () => {
  expect(padStartCells('5m', 5)).toBe('   5m')
  expect(padStartCells('13:44', 5)).toBe('13:44')
})

test('indexWidthFor 按总条数给出序号列宽', () => {
  expect(indexWidthFor(1)).toBe(1)
  expect(indexWidthFor(9)).toBe(1)
  expect(indexWidthFor(10)).toBe(2)
  expect(indexWidthFor(999)).toBe(3)
  expect(indexWidthFor(1000)).toBe(4)
})
